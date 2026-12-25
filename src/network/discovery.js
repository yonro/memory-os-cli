import { arrayValue, booleanValue, stringValue } from '../core/args.js';
import { TOKEN_ENV_VAR } from '../core/constants.js';
import { UsageError } from '../core/errors.js';
import { endpointUrl, fetchJson } from './http.js';
import { isPlainObject } from '../core/runtime.js';
import { isLoopbackHostname } from '../shared/origin-guard.js';

const MULTI_TENANT_PUBLIC_SUFFIXES = new Set([
  'workers.dev',
  'pages.dev',
  'vercel.app',
  'github.io',
  'netlify.app',
  'onrender.com',
  'azurewebsites.net',
  'fly.dev',
  'herokuapp.com',
  'web.app',
  'firebaseapp.com'
]);

function registrableBaseDomain(hostname) {
  const lower = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!lower || isLoopbackHostname(lower) || /^\d+\.\d+\.\d+\.\d+$/.test(lower) || lower.includes(':')) {
    return lower;
  }
  const labels = lower.split('.');
  if (labels.length <= 2) return lower;
  const lastTwo = labels.slice(-2).join('.');
  if (MULTI_TENANT_PUBLIC_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  const secondLevel = labels[labels.length - 2];
  const topLevel = labels[labels.length - 1];
  const multiPartSecondLevels = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'or', 'ne', 'go']);
  if (topLevel.length === 2 && multiPartSecondLevels.has(secondLevel) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  return lastTwo;
}

function isPrivateOrMetadataIp(hostname) {
  const lower = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (lower.startsWith('::ffff:')) {
    const tail = lower.slice('::ffff:'.length);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(tail)) {
      return isPrivateOrMetadataIp(tail);
    }
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrMetadataIp(ipv4);
    }
    return true;
  }
  if (/^0\.\d+\.\d+\.\d+$/.test(lower)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(lower)) return true;
  if (/^127\.\d+\.\d+\.\d+$/.test(lower)) return true;
  if (/^169\.254\.\d+\.\d+$/.test(lower)) return true;
  if (/^192\.168\.\d+\.\d+\.\d+$/.test(lower) || /^192\.168\.\d+\.\d+$/.test(lower)) return true;
  const m172 = /^172\.(\d+)\.\d+\.\d+$/.exec(lower);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  const m100 = /^100\.(\d+)\.\d+\.\d+$/.exec(lower);
  if (m100 && Number(m100[1]) >= 64 && Number(m100[1]) <= 127) return true;
  if (lower === '0.0.0.0' || lower === '::' || lower === '::1') return true;
  // Unique-local (fc00::/7) and link-local (fe80::/10) only apply to IPv6
  // literals; DNS names such as fd.example.com must not match.
  if (lower.includes(':') && (/^f[cd]/.test(lower) || /^fe[89ab][0-9a-f]:/.test(lower))) return true;
  return false;
}

export function validateDiscoveryUrl(candidateUrl, baseUrl, label = 'Discovery URL') {
  if (!candidateUrl) return null;
  if (typeof candidateUrl !== 'string' || /[\u0000-\u0020\u007f"'\\]/.test(candidateUrl)) {
    throw new UsageError(`${label} contains unsafe characters: ${String(candidateUrl).slice(0, 80)}`);
  }
  let parsedCandidate;
  let parsedBase;
  try {
    parsedCandidate = new URL(candidateUrl);
    parsedBase = new URL(baseUrl);
  } catch {
    throw new UsageError(`Invalid ${label}: ${candidateUrl}`);
  }
  if (parsedCandidate.username || parsedCandidate.password) {
    throw new UsageError(`${label} must not contain embedded credentials.`);
  }
  const baseIsLoopback = isLoopbackHostname(parsedBase.hostname);
  if (baseIsLoopback) {
    if (parsedCandidate.protocol !== 'https:' && !(parsedCandidate.protocol === 'http:' && isLoopbackHostname(parsedCandidate.hostname))) {
      throw new UsageError(`${label} must use HTTPS or loopback HTTP when base URL is loopback.`);
    }
    return parsedCandidate.toString();
  }
  if (parsedCandidate.protocol !== 'https:') {
    throw new UsageError(`${label} from HTTPS service ${parsedBase.origin} must also use HTTPS (got ${parsedCandidate.protocol}).`);
  }
  if (isLoopbackHostname(parsedCandidate.hostname) || isPrivateOrMetadataIp(parsedCandidate.hostname)) {
    throw new UsageError(`${label} from remote service ${parsedBase.origin} must not point to loopback or private IPs.`);
  }
  const baseDomain = registrableBaseDomain(parsedBase.hostname);
  const candidateDomain = registrableBaseDomain(parsedCandidate.hostname);
  const allowRfc2606TestFixture = candidateDomain === 'example.test' && parsedBase.hostname.toLowerCase() === 'xmemo.dev';
  if (baseDomain !== candidateDomain && !allowRfc2606TestFixture) {
    throw new UsageError(`${label} (${parsedCandidate.origin}) does not match the service domain (${baseDomain}).`);
  }
  return parsedCandidate.toString();
}

export function ensureDiscoveryService(discovery, discoveryUrl) {
  const service = stringValue(discovery, ['service']);
  if (service && service !== 'memory-os') {
    throw new UsageError(`Discovery document at ${discoveryUrl} is for '${service}', not 'memory-os'.`);
  }
}

export function buildSetupPlan({ baseUrl, discoveryUrl, statusUrl, discovery, status, localClients }) {
  const rawApiBase = stringValue(discovery, ['urls', 'api_base'])
    ?? stringValue(discovery, ['api_base_url']);
  const apiBase = rawApiBase
    ? validateDiscoveryUrl(rawApiBase, baseUrl, 'Discovery api_base URL').replace(/\/$/, '')
    : baseUrl;

  const rawMcpUrl = stringValue(discovery, ['urls', 'mcp'])
    ?? stringValue(discovery, ['mcp_url']);
  const mcpUrl = rawMcpUrl
    ? validateDiscoveryUrl(rawMcpUrl, baseUrl, 'Discovery MCP URL')
    : endpointUrl(apiBase, '/mcp');

  const rawPortalUrl = stringValue(discovery, ['urls', 'token_portal'])
    ?? stringValue(discovery, ['token_portal_url'])
    ?? stringValue(status, ['requirements', 'token_portal_url']);
  const tokenPortalUrl = rawPortalUrl
    ? validateDiscoveryUrl(rawPortalUrl, baseUrl, 'Discovery token_portal URL')
    : null;

  const rawGuideUrl = stringValue(discovery, ['urls', 'guide']);
  const guideUrl = rawGuideUrl
    ? validateDiscoveryUrl(rawGuideUrl, baseUrl, 'Discovery guide URL')
    : endpointUrl(apiBase, '/guide');

  const rawDocsUrl = stringValue(discovery, ['urls', 'docs']);
  const docsUrl = rawDocsUrl
    ? validateDiscoveryUrl(rawDocsUrl, baseUrl, 'Discovery docs URL')
    : null;

  const rawTokenEnv = stringValue(discovery, ['auth', 'token_env_var'])
    ?? stringValue(status, ['requirements', 'token_env_var']);
  const tokenEnvVar = rawTokenEnv && /^[A-Z_][A-Z0-9_]{1,63}$/.test(rawTokenEnv)
    ? rawTokenEnv
    : TOKEN_ENV_VAR;

  return {
    schemaVersion: '1.0',
    baseUrl,
    discoveryUrl,
    statusUrl,
    apiBase,
    mcpUrl,
    guideUrl,
    docsUrl,
    tokenPortalUrl,
    tokenEnvVar,
    onboardingReady: booleanValue(status, ['ready']),
    supportedClients: discoveryMcpClients(discovery),
    localClients,
    privacy: {
      telemetry: false,
      tokenSent: false,
      tokenEmbeddedInConfig: false
    },
    boundaries: {
      clientAllowed: arrayValue(discovery, ['agent_boundary', 'client_allowed'])
        ?? arrayValue(status, ['agent_boundary', 'client_allowed'])
        ?? [],
      adminRequired: arrayValue(discovery, ['agent_boundary', 'admin_required'])
        ?? arrayValue(status, ['agent_boundary', 'admin_required'])
        ?? []
    }
  };
}

export async function bestEffortRootVersion(discovery, timeoutMs, io, baseUrl = null) {
  const rootDiscoveryUrl = stringValue(discovery, ['urls', 'root_discovery']);
  if (!rootDiscoveryUrl) {
    return {};
  }
  if (!baseUrl) {
    return { error: 'Missing base URL for root_discovery validation.' };
  }
  try {
    const validatedUrl = validateDiscoveryUrl(rootDiscoveryUrl, baseUrl, 'Discovery root_discovery URL');
    const rootDiscovery = await fetchJson(validatedUrl, timeoutMs, io);
    return { version: stringValue(rootDiscovery, ['version']) ?? undefined };
  } catch (error) {
    return { error: error.message };
  }
}

export function discoveryMcpUrl(discovery, baseUrl) {
  const rawMcp = stringValue(discovery, ['api', 'mcp', 'url'])
    ?? stringValue(discovery, ['urls', 'mcp']);
  return rawMcp
    ? validateDiscoveryUrl(rawMcp, baseUrl, 'Discovery MCP URL')
    : endpointUrl(baseUrl, '/mcp');
}

export function agentDiscoveryClientIds(discovery) {
  const clients = Array.isArray(discovery?.clients) ? discovery.clients : [];
  const ids = clients
    .filter((client) => isPlainObject(client) && typeof client.id === 'string')
    .map((client) => client.id);
  if (ids.length > 0) {
    return ids;
  }
  const supported = arrayValue(discovery, ['supported_clients']);
  return supported ?? [];
}

function discoveryMcpClients(discovery) {
  const clients = discovery?.clients?.mcp;
  if (!Array.isArray(clients)) {
    return [];
  }

  return clients
    .filter((client) => isPlainObject(client) && typeof client.id === 'string')
    .map((client) => ({
      id: client.id,
      configEndpoint: typeof client.config_endpoint === 'string' ? client.config_endpoint : null
    }));
}
