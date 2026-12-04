import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';

import { hasFlag, optionValue, parseIntegerInRange } from '../../core/args.js';
import {
  AGENT_ID_HEADER,
  AGENT_INSTANCE_HEADER,
  CLI_VERSION,
  COMMAND_NAME,
  DEFAULT_PROXY_HOST,
  DEFAULT_PROXY_PORT,
  DEVICE_ID_ENV_VAR,
  DEVICE_ID_HEADER,
  DEVICE_LABEL_ENV_VAR,
  DEVICE_LABEL_HEADER,
  PRODUCT_NAME,
  TOKEN_ENV_VAR
} from '../../core/constants.js';
import { assertServiceOrigin } from '../../api/client.js';
import { assertCredentialOrigin } from '../../api/service-context.js';
import { credentialsPath, readStoredCredential, resolveCredentialToken, resolveEnvironmentToken, validateToken } from '../../network/auth.js';
import { baseUrlOption } from '../../network/base-url.js';
import { endpointUrl } from '../../network/http.js';
import { UsageError } from '../../core/errors.js';
import { writeLine } from '../../core/io.js';
import { atomicWriteFile, closeServer, parseJsonConfig, readAll, readTextIfExists, waitForShutdown } from '../../core/runtime.js';
import { configRoot } from '../identity/paths.js';
import { isLoopbackHostname } from '../../shared/origin-guard.js';

const MAX_PROXY_REQUEST_BYTES = 4 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 30_000;

function verifyBearerTokenConstantTime(headerValue, expectedToken) {
  if (typeof headerValue !== 'string' || !expectedToken) return false;
  const match = headerValue.match(/^Bearer\s+([^\s\u0000-\u001f\u007f]+)$/i);
  if (!match) return false;
  const suppliedDigest = crypto.createHash('sha256').update(match[1], 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expectedToken, 'utf8').digest();
  return crypto.timingSafeEqual(suppliedDigest, expectedDigest);
}

function isAllowedLoopbackHostHeader(hostHeader, boundPort) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false;
  const normalized = hostHeader.trim().toLowerCase();
  return normalized === `127.0.0.1:${boundPort}`
    || normalized === `localhost:${boundPort}`
    || normalized === `[::1]:${boundPort}`;
}

async function resolveOrCreateProxySecret(env, requireProxyToken) {
  const envSecret = typeof env?.XMEMO_PROXY_TOKEN === 'string' ? env.XMEMO_PROXY_TOKEN.trim() : '';
  if (envSecret) {
    return { secret: envSecret, secretPath: null };
  }
  if (!requireProxyToken) {
    return { secret: null, secretPath: null };
  }
  const secretPath = path.join(configRoot(env), 'proxy-secret.json');
  const existing = await readTextIfExists(secretPath);
  if (existing.trim()) {
    const parsed = parseJsonConfig(existing, secretPath);
    if (typeof parsed?.proxyToken === 'string' && parsed.proxyToken.length >= 32) {
      return { secret: parsed.proxyToken, secretPath };
    }
  }
  const generated = crypto.randomBytes(32).toString('hex');
  await atomicWriteFile(secretPath, `${JSON.stringify({ version: 1, proxyToken: generated, createdAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
  return { secret: generated, secretPath };
}

export async function mcpProxyCommand(args, io, { agentIdentity }) {
  const baseUrl = assertServiceOrigin(baseUrlOption(args, io.env));
  const mcpUrl = endpointUrl(baseUrl, '/mcp');
  const rawHost = optionValue(args, '--host') ?? DEFAULT_PROXY_HOST;
  if (!isLoopbackHostname(rawHost)) {
    throw new UsageError(`Refusing to bind local MCP proxy to non-loopback host "${rawHost}". Use 127.0.0.1, ::1, or localhost.`);
  }
  const host = rawHost === '[::1]' ? '::1' : rawHost;
  const port = parseIntegerInRange(optionValue(args, '--port') ?? String(DEFAULT_PROXY_PORT), '--port', { min: 0, max: 65535 });
  const environmentToken = resolveEnvironmentToken(io.env);
  const credential = environmentToken ? null : await readStoredCredential(io.env);
  const token = environmentToken ?? credential?.token ?? await resolveCredentialToken(io.env);
  if (!token) {
    throw new UsageError(`No token found. Run \`${COMMAND_NAME} login\` or \`${COMMAND_NAME} token add --from-stdin --allow-plaintext\` first.`);
  }
  assertCredentialOrigin({
    baseUrl,
    token,
    tokenSource: environmentToken ? 'environment' : 'credential-file',
    credential,
    env: io.env,
    allowLegacyCredential: hasFlag(args, '--allow-legacy-credential')
  });
  validateToken(token);
  const identity = await agentIdentity('copilot-cli', io.env);
  const { secret: proxySecret, secretPath } = await resolveOrCreateProxySecret(io.env, hasFlag(args, '--require-proxy-token'));

  let boundPort = port;
  const server = http.createServer(async (request, response) => {
    try {
      await handleMcpProxyRequest({ request, response, mcpUrl, token, identity, io, boundPort, proxySecret });
    } catch (error) {
      if (!response.headersSent) {
        response.statusCode = 502;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: 'mcp_proxy_error', message: 'Upstream MCP request failed.' }));
      } else {
        response.destroy(error);
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const addr = server.address();
      if (addr && typeof addr === 'object' && addr.port) {
        boundPort = addr.port;
      }
      resolve();
    });
  });

  const displayHost = host === '::1' ? '[::1]' : host;
  writeLine(io.stdout, `${PRODUCT_NAME} MCP proxy listening on http://${displayHost}:${boundPort}/mcp`);
  writeLine(io.stdout, `Forwarding to ${mcpUrl}`);
  writeLine(io.stdout, `Credential source: ${TOKEN_ENV_VAR} or ${credentialsPath(io.env)}`);
  if (secretPath) {
    writeLine(io.stdout, `Local proxy auth enabled (secret stored in ${secretPath})`);
  }
  if (io.onListening) {
    await io.onListening({ host: displayHost, port: boundPort, server });
  }
  if (io.keepAlive === false) {
    await closeServer(server);
    return 0;
  }

  await waitForShutdown(server, io);
  return 0;
}

export async function handleMcpProxyRequest({ request, response, mcpUrl, token, identity, io, boundPort, proxySecret = null }) {
  // 1. Block DNS rebinding via strict Host header check
  if (!isAllowedLoopbackHostHeader(request.headers.host, boundPort)) {
    response.statusCode = 403;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ error: 'forbidden_host', message: 'Invalid Host header for loopback MCP proxy.' }));
    return;
  }

  // 2. Block browser CSRF / cross-origin requests via Origin, Referer, and Fetch Metadata headers
  // Note: Node's built-in Undici fetch() sends `sec-fetch-mode: cors`, so we check `sec-fetch-site`
  // (browsers set `cross-site` or `same-site` on cross-origin requests) rather than `sec-fetch-mode`.
  const secFetchSite = String(request.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
  if (
    request.headers.origin !== undefined
    || request.headers.referer !== undefined
    || (secFetchSite !== '' && secFetchSite !== 'none')
  ) {
    response.statusCode = 403;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ error: 'browser_request_blocked', message: 'Browser cross-origin requests are not permitted.' }));
    return;
  }

  // 3. Optional local proxy Bearer secret check
  if (proxySecret && !verifyBearerTokenConstantTime(request.headers.authorization, proxySecret)) {
    response.statusCode = 401;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ error: 'unauthorized', message: 'Missing or invalid local proxy token.' }));
    return;
  }

  const requestUrl = new URL(request.url ?? '/', `http://127.0.0.1:${boundPort}`);
  if (requestUrl.pathname !== '/mcp') {
    response.statusCode = 404;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ error: 'not_found' }));
    return;
  }
  if (request.method === 'DELETE') {
    const deleteHeaders = {
      authorization: `Bearer ${token}`,
      [AGENT_ID_HEADER]: identity.agentId,
      [AGENT_INSTANCE_HEADER]: identity.agentInstanceId,
      'user-agent': `XMemo-CLI-Proxy/${CLI_VERSION} (+https://github.com/yonro/memory-os-cli)`
    };
    const delDevId = typeof io.env?.[DEVICE_ID_ENV_VAR] === 'string' ? io.env[DEVICE_ID_ENV_VAR].replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim() : '';
    const delDevLabel = typeof io.env?.[DEVICE_LABEL_ENV_VAR] === 'string' ? io.env[DEVICE_LABEL_ENV_VAR].replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim() : '';
    if (delDevId) deleteHeaders[DEVICE_ID_HEADER] = delDevId.slice(0, 256);
    if (delDevLabel) deleteHeaders[DEVICE_LABEL_HEADER] = delDevLabel.slice(0, 256);
    const delSessionId = request.headers['mcp-session-id'];
    if (delSessionId) {
      const cleanSession = Array.isArray(delSessionId) ? delSessionId[0] : delSessionId;
      if (typeof cleanSession === 'string' && !/[\r\n]/.test(cleanSession)) {
        deleteHeaders['mcp-session-id'] = cleanSession;
      }
    }
    const delUpstream = await io.fetch(mcpUrl, {
      method: 'DELETE',
      headers: deleteHeaders,
      redirect: 'error',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
    await delUpstream.body?.cancel?.().catch?.(() => {});
    response.statusCode = delUpstream.status;
    response.end();
    return;
  }
  if (request.method !== 'POST') {
    response.statusCode = 405;
    response.setHeader('allow', 'POST, DELETE');
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ error: 'method_not_allowed' }));
    return;
  }

  // 4. Require application/json Content-Type
  const contentType = String(request.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    response.statusCode = 415;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ error: 'unsupported_media_type', message: 'Content-Type must be application/json.' }));
    return;
  }

  let body;
  try {
    body = await readAll(request, MAX_PROXY_REQUEST_BYTES);
  } catch (error) {
    if (error instanceof UsageError) {
      response.statusCode = 413;
      response.setHeader('connection', 'close');
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ error: 'payload_too_large', message: error.message }));
      request.destroy?.();
      return;
    }
    throw error;
  }

  const upstreamHeaders = {
    accept: String(request.headers.accept || 'application/json, text/event-stream'),
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    [AGENT_ID_HEADER]: identity.agentId,
    [AGENT_INSTANCE_HEADER]: identity.agentInstanceId,
    'user-agent': `XMemo-CLI-Proxy/${CLI_VERSION} (+https://github.com/yonro/memory-os-cli)`
  };
  const postDevId = typeof io.env?.[DEVICE_ID_ENV_VAR] === 'string' ? io.env[DEVICE_ID_ENV_VAR].replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim() : '';
  const postDevLabel = typeof io.env?.[DEVICE_LABEL_ENV_VAR] === 'string' ? io.env[DEVICE_LABEL_ENV_VAR].replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim() : '';
  if (postDevId) upstreamHeaders[DEVICE_ID_HEADER] = postDevId.slice(0, 256);
  if (postDevLabel) upstreamHeaders[DEVICE_LABEL_HEADER] = postDevLabel.slice(0, 256);
  const sessionId = request.headers['mcp-session-id'];
  if (sessionId) {
    const cleanSession = Array.isArray(sessionId) ? sessionId[0] : sessionId;
    if (typeof cleanSession === 'string' && !/[\r\n]/.test(cleanSession)) {
      upstreamHeaders['mcp-session-id'] = cleanSession;
    }
  }

  const clientAbort = new AbortController();
  const onClientClose = () => {
    if (!response.writableEnded) {
      clientAbort.abort();
    }
  };
  response.once?.('close', onClientClose);

  try {
    const upstream = await io.fetch(mcpUrl, {
      method: 'POST',
      headers: upstreamHeaders,
      body,
      redirect: 'error',
      signal: AbortSignal.any([clientAbort.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)])
    });

    response.statusCode = upstream.status;
    for (const header of ['content-type', 'mcp-session-id']) {
      const value = upstream.headers?.get?.(header);
      if (value) {
        response.setHeader(header, value);
      }
    }

    if (upstream.body?.getReader) {
      const reader = upstream.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) response.write(Buffer.from(value));
        }
        response.end();
      } finally {
        reader.releaseLock();
      }
    } else {
      const buffer = Buffer.from(await upstream.arrayBuffer());
      response.end(buffer);
    }
  } finally {
    response.off?.('close', onClientClose);
  }
}
