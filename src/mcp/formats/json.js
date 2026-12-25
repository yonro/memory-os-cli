import {
  AGENT_INSTANCE_ENV_VAR,
  AGENT_ID_HEADER,
  AGENT_INSTANCE_HEADER,
  MCP_SERVER_NAME,
  TOKEN_ENV_VAR
} from '../../core/constants.js';
import { UsageError } from '../../core/errors.js';
import {
  atomicWriteFile,
  backupJsoncSource,
  isDeepEqual,
  isPlainObject,
  parseJsonConfig,
  readTextIfExists
} from '../../core/runtime.js';
import { envReferenceIdentity } from '../identity/device.js';
import { existingJsonMcpServerName, knownMcpServerNames } from '../core/names.js';

export const MCP_CLIENT_INPUT_ALIASES = Object.freeze(new Map([
  ['devin-desktop', 'windsurf']
]));

let registryGetClient = null;
let registryGetAllClients = null;

export function setJsonClientRegistryLookup(getClientFn, getAllClientsFn) {
  registryGetClient = getClientFn;
  registryGetAllClients = getAllClientsFn;
}

export function resolveClientAlias(clientId) {
  if (typeof clientId !== 'string') {
    return clientId;
  }
  return MCP_CLIENT_INPUT_ALIASES.get(clientId) ?? clientId;
}

function toJsonDefinition(client) {
  if (!client || client.mcp?.configKind !== 'json') return null;
  return {
    id: client.id,
    label: client.label,
    defaultConfigPath: client.mcp.defaultConfigPath,
    configKind: 'json',
    section: client.mcp.section ?? 'mcpServers',
    serverKind: client.mcp.serverKind ?? 'http',
    urlKey: client.mcp.urlKey ?? 'url',
    authentication: client.mcp.authentication ?? 'env-bearer',
    bearerSyntax: client.mcp.bearerSyntax ?? 'env-colon',
    bearerTokenEnvVar: client.mcp.bearerTokenEnvVar,
    defaultIdentityId: client.mcp.defaultIdentityId,
    mergeExperimentalModelContextProtocolServers: Boolean(client.mcp.mergeExperimentalModelContextProtocolServers),
    requiredTopLevel: client.mcp.requiredTopLevel,
    extra: client.mcp.extra,
    omitIdentityHeaders: Boolean(client.mcp.omitIdentityHeaders)
  };
}

export function jsonMcpClientDefinition(clientId) {
  if (!registryGetClient) return null;
  return toJsonDefinition(registryGetClient(resolveClientAlias(clientId)));
}

export function jsonMcpClientIds() {
  if (!registryGetAllClients) return [];
  return registryGetAllClients()
    .filter((client) => client?.mcp?.configKind === 'json')
    .map((client) => client.id);
}

export const JSON_MCP_CLIENT_DEFINITIONS = new Proxy([], {
  get(_target, prop) {
    const dynamicList = registryGetAllClients
      ? registryGetAllClients().map(toJsonDefinition).filter(Boolean)
      : [];
    const val = Reflect.get(dynamicList, prop, dynamicList);
    return typeof val === 'function' ? val.bind(dynamicList) : val;
  }
});

export function jsonClientConfig(clientId, mcpUrl, identity, options = {}) {
  const definition = requireJsonMcpClientDefinition(clientId);
  const serverCfg = sectionConfig(definition.section, jsonClientServerConfig(clientId, mcpUrl, identity, options));
  if (definition.requiredTopLevel && isPlainObject(definition.requiredTopLevel)) {
    return {
      ...definition.requiredTopLevel,
      ...serverCfg
    };
  }
  return serverCfg;
}

export function jsonClientSnippet(clientId, mcpUrl, identity, options = {}) {
  return `${JSON.stringify(jsonClientConfig(clientId, mcpUrl, identity, options), null, 2)}\n`;
}

export function jsonClientServerConfig(clientId, mcpUrl, identity, options = {}) {
  const definition = requireJsonMcpClientDefinition(clientId);
  const resolvedIdentity = identity ?? envReferenceIdentity(definition.defaultIdentityId ?? definition.id);
  return serverConfigFromDefinition(definition, mcpUrl, resolvedIdentity, options);
}

export async function mergeJsonClientMcpConfig(clientId, configPath, mcpUrl, identity, force = false, options = {}) {
  const definition = requireJsonMcpClientDefinition(clientId);
  const serverConfig = serverConfigFromDefinition(definition, mcpUrl, identity, options);
  return await mergeJsonSectionConfig(configPath, definition.section, serverConfig, definition.section, (parsed) => {
    if (definition.mergeExperimentalModelContextProtocolServers && isPlainObject(parsed.experimental)) {
      mergeExperimentalModelContextProtocolServers(parsed, serverConfig, mcpUrl);
    }
  }, force, definition.requiredTopLevel, definition.id);
}

function requireJsonMcpClientDefinition(clientId) {
  const definition = jsonMcpClientDefinition(clientId);
  if (!definition) {
    throw new UsageError(`Unsupported JSON MCP client: ${clientId}`);
  }
  return definition;
}

function sectionConfig(sectionName, serverConfig) {
  return {
    [sectionName]: {
      [MCP_SERVER_NAME]: serverConfig
    }
  };
}

function serverConfigFromDefinition(definition, mcpUrl, identity, options = {}) {
  if (definition.id === 'cursor' && options.auth === 'oauth') {
    return { type: 'http', url: mcpUrl };
  }
  if (definition.id === 'kiro') {
    const auth = options.auth ?? 'oauth';
    if (!['oauth', 'key'].includes(auth)) throw new UsageError('Kiro --auth must be oauth or key.');
    const headers = headersForDefinition(definition, identity);
    return auth === 'key'
      ? { url: mcpUrl, headers: { ...headers, Authorization: 'Bearer ${XMEMO_KEY}' } }
      : { url: mcpUrl, headers, oauth: { oauthScopes: ['memory:read', 'memory:write', 'knowledge:read'] } };
  }
  if (definition.serverKind === 'mcp-remote-command') {
    return mcpRemoteCommandJsonServerConfig(mcpUrl, identity);
  }

  if (definition.serverKind === 'nested-transport') {
    return {
      transport: {
        type: 'streamable-http',
        url: mcpUrl,
        headers: headersForDefinition(definition, identity)
      }
    };
  }

  if (definition.serverKind === 'remote') {
    return {
      type: 'remote',
      url: mcpUrl,
      enabled: true,
      headers: headersForDefinition(definition, identity)
    };
  }

  if (definition.authentication === 'bearer-token-env-var') {
    return {
      ...(definition.extra ?? {}),
      [definition.urlKey]: mcpUrl,
      bearerTokenEnvVar: definition.bearerTokenEnvVar,
      headers: headersForDefinition(definition, identity)
    };
  }

  const headers = headersForDefinition(definition, identity);
  const config = {
    ...(definition.extra ?? {}),
    [definition.urlKey]: mcpUrl
  };
  if (headers && Object.keys(headers).length > 0) {
    config.headers = headers;
  }
  return config;
}

function headersForDefinition(definition, identity) {
  if (definition.omitIdentityHeaders) {
    return undefined;
  }
  if (definition.id === 'muse-code') {
    const headers = {};
    if (identity?.agentId && !identity.agentId.includes('${')) {
      headers[AGENT_ID_HEADER] = identity.agentId;
    }
    if (identity?.agentInstanceId && !identity.agentInstanceId.includes('${')) {
      headers[AGENT_INSTANCE_HEADER] = identity.agentInstanceId;
    }
    return Object.keys(headers).length > 0 ? headers : undefined;
  }

  const headers = {
    [AGENT_ID_HEADER]: identity.agentId,
    [AGENT_INSTANCE_HEADER]: identity.agentInstanceId
  };

  if (definition.authentication === 'env-bearer') {
    headers.Authorization = authorizationHeader(definition.bearerSyntax);
  }

  return orderedHeaders(headers);
}

function orderedHeaders(headers) {
  if (!headers.Authorization) {
    return headers;
  }
  return {
    Authorization: headers.Authorization,
    [AGENT_ID_HEADER]: headers[AGENT_ID_HEADER],
    [AGENT_INSTANCE_HEADER]: headers[AGENT_INSTANCE_HEADER]
  };
}

function authorizationHeader(syntax) {
  if (syntax === 'plain') {
    return `Bearer \${${TOKEN_ENV_VAR}}`;
  }
  return `Bearer \${env:${TOKEN_ENV_VAR}}`;
}

function mcpRemoteCommandJsonServerConfig(mcpUrl, identity) {
  return {
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      mcpUrl,
      '--header',
      `Authorization:Bearer \${${TOKEN_ENV_VAR}}`,
      '--header',
      `${AGENT_ID_HEADER}:${identity.agentId}`,
      '--header',
      `${AGENT_INSTANCE_HEADER}:\${${AGENT_INSTANCE_ENV_VAR}}`
    ],
    env: {
      [AGENT_INSTANCE_ENV_VAR]: identity.agentInstanceId
    }
  };
}

export async function removeJsonClientMcpConfig(clientId, configPath, options = {}) {
  const definition = requireJsonMcpClientDefinition(clientId);
  const existing = await readTextIfExists(configPath);
  if (existing.trim().length === 0) {
    return { removed: false, reason: 'missing' };
  }

  const parsed = parseJsonConfig(existing, configPath, { allowJsonc: true });
  if (!isPlainObject(parsed)) {
    throw new UsageError(`MCP JSON config must be an object: ${configPath}`);
  }

  if (clientId === 'muse-code') {
    const hasSnake = isPlainObject(parsed.mcp_servers);
    const hasCamel = isPlainObject(parsed.mcpServers);
    if (hasSnake && hasCamel) {
      throw new UsageError(`Both mcp_servers and mcpServers are present in ${configPath}. Muse drops the entire MCP configuration when both keys exist; please consolidate them into mcpServers manually.`);
    }
    if (hasSnake && !hasCamel) {
      parsed.mcpServers = parsed.mcp_servers;
      delete parsed.mcp_servers;
    }
  }

  let removed = false;
  const removedUrls = [];

  const section = parsed[definition.section];
  if (isPlainObject(section)) {
    for (const name of knownMcpServerNames()) {
      if (name in section) {
        const entryUrl = xMemoEntryUrl(section[name]);
        if (entryUrl) {
          removedUrls.push(entryUrl);
        }
        delete section[name];
        removed = true;
      }
    }
  }

  if (definition.mergeExperimentalModelContextProtocolServers && isPlainObject(parsed.experimental)) {
    const servers = parsed.experimental.modelContextProtocolServers;
    if (Array.isArray(servers)) {
      const originalLength = servers.length;
      parsed.experimental.modelContextProtocolServers = servers.filter((entry) => !isXMemoExperimentalEntry(entry, removedUrls));
      if (parsed.experimental.modelContextProtocolServers.length !== originalLength) {
        removed = true;
      }
    }
  }

  if (!removed) {
    return { removed: false, reason: 'not-found' };
  }

  if (!options.preview) {
    await backupJsoncSource(configPath, existing);
    await writeJsonConfigFile(configPath, parsed);
  }
  return { removed: true };
}

function xMemoEntryUrl(entry) {
  if (!isPlainObject(entry)) {
    return null;
  }
  if (isPlainObject(entry.transport) && typeof entry.transport.url === 'string') {
    return entry.transport.url;
  }
  if (typeof entry.url === 'string') {
    return entry.url;
  }
  return null;
}

function isXMemoExperimentalEntry(entry, removedUrls = []) {
  if (!isPlainObject(entry)) {
    return false;
  }
  const transport = entry.transport;
  if (!isPlainObject(transport)) {
    return false;
  }
  if (typeof transport.url === 'string') {
    if (transport.url.includes('xmemo.dev')) {
      return true;
    }
    if (removedUrls.includes(transport.url)) {
      return true;
    }
  }
  const headers = transport.headers;
  if (isPlainObject(headers)) {
    if (headers[AGENT_ID_HEADER] || headers[AGENT_INSTANCE_HEADER]) {
      return true;
    }
  }
  return false;
}

async function writeJsonConfigFile(filePath, data) {
  await atomicWriteFile(filePath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, followSymlink: true });
}

async function mergeJsonSectionConfig(configPath, sectionName, serverConfig, duplicatePath = sectionName, afterMerge, force = false, requiredTopLevel = null, clientId = null) {
  const existing = await readTextIfExists(configPath);
  const parsed = existing.trim().length === 0 ? {} : parseJsonConfig(existing, configPath, { allowJsonc: true });
  if (!isPlainObject(parsed)) {
    throw new UsageError(`MCP JSON config must be an object: ${configPath}`);
  }

  if (clientId === 'muse-code') {
    const hasSnake = isPlainObject(parsed.mcp_servers);
    const hasCamel = isPlainObject(parsed.mcpServers);
    if (hasSnake && hasCamel) {
      throw new UsageError(`Both mcp_servers and mcpServers are present in ${configPath}. Muse drops the entire MCP configuration when both keys exist; please consolidate them into mcpServers manually.`);
    }
    if (hasSnake && !hasCamel) {
      parsed.mcpServers = parsed.mcp_servers;
      delete parsed.mcp_servers;
    }
  }

  let missingTopLevel = false;
  if (requiredTopLevel && isPlainObject(requiredTopLevel)) {
    for (const [key, val] of Object.entries(requiredTopLevel)) {
      if (!(key in parsed)) {
        parsed[key] = val;
        missingTopLevel = true;
      }
    }
  }
  if (!isPlainObject(parsed[sectionName])) {
    parsed[sectionName] = {};
  }
  const existingName = existingJsonMcpServerName(parsed[sectionName]);
  if (existingName) {
    const existingEntry = parsed[sectionName][existingName];
    if (existingName === MCP_SERVER_NAME && isDeepEqual(existingEntry, serverConfig) && !missingTopLevel) {
      return { unchanged: true, configPath };
    }
    if (existingName !== MCP_SERVER_NAME && !force) {
      throw new UsageError(`MCP config already contains ${duplicatePath}.${existingName}. Edit ${configPath} manually to avoid duplicate server definitions, or use --force to overwrite.`);
    }
    if (existing.trim().length > 0) {
      try {
        await atomicWriteFile(`${configPath}.bak`, existing, { mode: 0o600 });
      } catch {}
    }
    if (existingName !== MCP_SERVER_NAME && force) {
      delete parsed[sectionName][existingName];
    }
  } else {
    await backupJsoncSource(configPath, existing);
  }
  parsed[sectionName][MCP_SERVER_NAME] = serverConfig;
  afterMerge?.(parsed);
  await writeJsonConfigFile(configPath, parsed);
  return { written: true, configPath };
}

function mergeExperimentalModelContextProtocolServers(parsed, serverConfig, mcpUrl) {
  if (!Array.isArray(parsed.experimental.modelContextProtocolServers)) {
    parsed.experimental.modelContextProtocolServers = [];
  }
  const hasXMemo = parsed.experimental.modelContextProtocolServers.some(
    (srv) => isPlainObject(srv) && isPlainObject(srv.transport) && srv.transport.url === mcpUrl
  );
  if (!hasXMemo) {
    parsed.experimental.modelContextProtocolServers.push(serverConfig);
  }
}
