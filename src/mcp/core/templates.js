import {
  AGENT_ID_HEADER,
  AGENT_INSTANCE_ENV_VAR,
  AGENT_INSTANCE_HEADER,
  COMMAND_NAME,
  DEFAULT_PROXY_PORT,
  MCP_SERVER_NAME,
  TOKEN_ENV_VAR
} from '../../core/constants.js';
import { codexTomlSnippet } from '../formats/toml.js';
import { envReferenceIdentity } from '../identity/device.js';
import {
  jsonClientConfig,
  jsonMcpClientDefinition
} from '../formats/json.js';

export function mcpConfigTemplate(clientId, mcpUrl, options = {}) {
  if (clientId === 'codex') {
    return {
      client: clientId,
      serverName: MCP_SERVER_NAME,
      snippetFormat: 'toml',
      snippet: codexTomlSnippet(mcpUrl),
      requiresEnv: [TOKEN_ENV_VAR],
      optionalEnv: [AGENT_INSTANCE_ENV_VAR],
      agentIdentity: {
        agentId: 'codex',
        agentIdHeader: AGENT_ID_HEADER,
        agentInstanceEnvVar: AGENT_INSTANCE_ENV_VAR,
        agentInstanceHeader: AGENT_INSTANCE_HEADER
      },
      agentInstanceGeneration: agentInstanceGenerationPolicy(clientId, options),
      writesTokenValue: false
    };
  }

  if (clientId === 'chatgpt') {
    const baseUrl = new URL(mcpUrl);
    baseUrl.pathname = '';
    const origin = baseUrl.toString().replace(/\/$/, '');
    return {
      client: clientId,
      serverName: MCP_SERVER_NAME,
      snippetFormat: 'json',
      authentication: 'oauth',
      authMode: 'oauth',
      snippet: {
        mcpServers: {
          [MCP_SERVER_NAME]: {
            url: mcpUrl,
            transport: 'streamable-http',
            auth: {
              type: 'oauth2',
              authorization_url: `${origin}/oauth/authorize`,
              token_url: `${origin}/oauth/token`,
              resource: mcpUrl,
              protected_resource_metadata_url: `${origin}/.well-known/oauth-protected-resource`,
              scopes: ['memory:read', 'memory:write', 'knowledge:read']
            }
          }
        }
      },
      requiresEnv: [],
      optionalEnv: [],
      agentIdentity: {
        agentId: 'chatgpt',
        agentIdHeader: AGENT_ID_HEADER,
        agentInstanceEnvVar: AGENT_INSTANCE_ENV_VAR,
        agentInstanceHeader: AGENT_INSTANCE_HEADER,
        identityHeadersSupported: false
      },
      agentInstanceGeneration: agentInstanceGenerationPolicy(clientId, options),
      mcpUrl,
      writesTokenValue: false
    };
  }

  if (clientId === 'autonomous-agent') {
    const auth = options.auth ?? 'oauth';
    const baseUrl = new URL(mcpUrl);
    baseUrl.pathname = '';
    const origin = baseUrl.toString().replace(/\/$/, '');
    if (auth === 'key') {
      return {
        client: clientId,
        serverName: MCP_SERVER_NAME,
        snippetFormat: 'json',
        authentication: 'env-bearer',
        authMode: 'key',
        snippet: {
          mcpServers: {
            [MCP_SERVER_NAME]: {
              type: 'http',
              transport: 'streamable-http',
              url: mcpUrl,
              headers: {
                Authorization: `Bearer \${${TOKEN_ENV_VAR}}`,
                [AGENT_ID_HEADER]: 'autonomous-agent',
                [AGENT_INSTANCE_HEADER]: `\${${AGENT_INSTANCE_ENV_VAR}}`
              }
            }
          }
        },
        requiresEnv: [TOKEN_ENV_VAR],
        optionalEnv: [AGENT_INSTANCE_ENV_VAR],
        agentIdentity: {
          agentId: 'autonomous-agent',
          agentIdHeader: AGENT_ID_HEADER,
          agentInstanceEnvVar: AGENT_INSTANCE_ENV_VAR,
          agentInstanceHeader: AGENT_INSTANCE_HEADER
        },
        agentInstanceGeneration: agentInstanceGenerationPolicy(clientId, options),
        mcpUrl,
        writesTokenValue: false
      };
    }
    return {
      client: clientId,
      serverName: MCP_SERVER_NAME,
      snippetFormat: 'json',
      authentication: 'oauth',
      authMode: 'oauth',
      snippet: {
        mcpServers: {
          [MCP_SERVER_NAME]: {
            type: 'http',
            transport: 'streamable-http',
            url: mcpUrl,
            headers: {
              [AGENT_ID_HEADER]: 'autonomous-agent',
              [AGENT_INSTANCE_HEADER]: `\${${AGENT_INSTANCE_ENV_VAR}}`
            },
            auth: {
              type: 'oauth2',
              flow: 'authorization_code',
              pkce_required: true,
              resource: mcpUrl,
              authorization_server_metadata_url: `${origin}/.well-known/oauth-authorization-server`,
              protected_resource_metadata_url: `${origin}/.well-known/oauth-protected-resource`,
              authorization_url: `${origin}/oauth/authorize`,
              token_url: `${origin}/oauth/token`,
              scopes: ['memory:read', 'memory:write', 'knowledge:read']
            }
          }
        }
      },
      requiresEnv: [],
      optionalEnv: [AGENT_INSTANCE_ENV_VAR],
      agentIdentity: {
        agentId: 'autonomous-agent',
        agentIdHeader: AGENT_ID_HEADER,
        agentInstanceEnvVar: AGENT_INSTANCE_ENV_VAR,
        agentInstanceHeader: AGENT_INSTANCE_HEADER
      },
      agentInstanceGeneration: agentInstanceGenerationPolicy(clientId, options),
      mcpUrl,
      writesTokenValue: false
    };
  }

  const jsonDefinition = jsonMcpClientDefinition(clientId);
  if (jsonDefinition) {
    const identityClientId = jsonDefinition.defaultIdentityId ?? clientId;
    const isOAuth = (jsonDefinition.authentication === 'oauth' && !(clientId === 'kiro' && options.auth === 'key'))
      || (clientId === 'cursor' && options.auth === 'oauth');
    const omitInstanceEnv = Boolean(jsonDefinition.omitIdentityHeaders) || (clientId === 'cursor' && options.auth === 'oauth');
    return isOAuth
      ? oauthJsonMcpTemplate(clientId, identityClientId, mcpUrl, jsonClientConfig(clientId, mcpUrl, undefined, options), { ...options, omitInstanceEnv })
      : bearerJsonMcpTemplate(clientId, identityClientId, mcpUrl, jsonClientConfig(clientId, mcpUrl, undefined, options), options);
  }

  // TOML/YAML clients (Grok, Hermes) must get the snippet in their own format,
  // the same one `mcp add` writes, not the generic JSON fallback below.
  const registryClient = options.mcpClients?.get?.(clientId);
  const nativeKind = registryClient?.mcp?.configKind ?? registryClient?.configKind;
  const nativeSnippet = registryClient?.mcp?.buildSnippet ?? registryClient?.buildSnippet;
  if ((nativeKind === 'toml' || nativeKind === 'yaml') && typeof nativeSnippet === 'function') {
    return {
      client: clientId,
      serverName: MCP_SERVER_NAME,
      snippetFormat: nativeKind,
      snippet: nativeSnippet(mcpUrl, envReferenceIdentity(clientId)),
      requiresEnv: [TOKEN_ENV_VAR],
      optionalEnv: [AGENT_INSTANCE_ENV_VAR],
      agentIdentity: {
        agentId: clientId,
        agentIdHeader: AGENT_ID_HEADER,
        agentInstanceEnvVar: AGENT_INSTANCE_ENV_VAR,
        agentInstanceHeader: AGENT_INSTANCE_HEADER
      },
      agentInstanceGeneration: agentInstanceGenerationPolicy(clientId, options),
      mcpUrl,
      writesTokenValue: false
    };
  }

  return {
    client: clientId,
    serverName: MCP_SERVER_NAME,
    snippetFormat: 'json',
    snippet: {
      mcpServers: {
        [MCP_SERVER_NAME]: {
          type: 'http',
          url: mcpUrl,
          headers: {
            Authorization: `Bearer \${${TOKEN_ENV_VAR}}`,
            [AGENT_ID_HEADER]: clientId,
            [AGENT_INSTANCE_HEADER]: `\${${AGENT_INSTANCE_ENV_VAR}}`
          }
        }
      }
    },
    requiresEnv: [TOKEN_ENV_VAR],
    optionalEnv: [AGENT_INSTANCE_ENV_VAR],
    agentIdentity: {
      agentId: clientId,
      agentIdHeader: AGENT_ID_HEADER,
      agentInstanceEnvVar: AGENT_INSTANCE_ENV_VAR,
      agentInstanceHeader: AGENT_INSTANCE_HEADER
    },
    agentInstanceGeneration: agentInstanceGenerationPolicy(clientId, options),
    writesTokenValue: false
  };
}

export function mcpCopilotOAuthTemplate(clientId, mcpUrl, options = {}) {
  return {
    client: clientId,
    serverName: MCP_SERVER_NAME,
    snippetFormat: 'json',
    authentication: 'oauth',
    authMode: 'oauth',
    requiresLocalCommand: null,
    snippet: {
      mcpServers: {
        [MCP_SERVER_NAME]: {
          type: 'http',
          url: mcpUrl
        }
      }
    },
    requiresEnv: [],
    optionalEnv: [],
    agentIdentity: {
      agentId: clientId,
      agentIdHeader: AGENT_ID_HEADER,
      agentInstanceEnvVar: AGENT_INSTANCE_ENV_VAR,
      agentInstanceHeader: AGENT_INSTANCE_HEADER
    },
    agentInstanceGeneration: agentInstanceGenerationPolicy(clientId, options),
    writesTokenValue: false
  };
}

export function mcpLocalProxyTemplate(clientId, proxyUrl, options = {}) {
  return {
    client: clientId,
    serverName: MCP_SERVER_NAME,
    snippetFormat: 'json',
    snippet: {
      mcpServers: {
        [MCP_SERVER_NAME]: {
          type: 'http',
          url: proxyUrl
        }
      }
    },
    requiresCredential: [`${COMMAND_NAME} login`, `${COMMAND_NAME} token add --from-stdin --allow-plaintext`],
    requiresLocalCommand: `${COMMAND_NAME} mcp proxy --port ${new URL(proxyUrl).port || DEFAULT_PROXY_PORT}`,
    agentIdentity: {
      agentId: clientId,
      agentIdHeader: AGENT_ID_HEADER,
      agentInstanceEnvVar: AGENT_INSTANCE_ENV_VAR,
      agentInstanceHeader: AGENT_INSTANCE_HEADER
    },
    agentInstanceGeneration: agentInstanceGenerationPolicy(clientId, options),
    writesTokenValue: false
  };
}

export function agentInstanceGenerationPolicy(clientId, options = {}) {
  const automaticCommand = options.mcpClients?.has(clientId)
    ? `${COMMAND_NAME} mcp add ${clientId} --write`
    : clientId === 'copilot-cli'
      ? `${COMMAND_NAME} setup copilot --write`
      : null;
  return {
    requiredForHeaders: true,
    stablePerInstall: true,
    automaticCommand,
    generatedPattern: `xmemo-${clientId}-<uuid>`,
    storagePath: `~/.config/xmemo/agent-instances/${clientId}.json`,
    manualEnvVar: AGENT_INSTANCE_ENV_VAR
  };
}

function bearerJsonMcpTemplate(clientId, identityClientId, mcpUrl, snippet, options) {
  return {
    client: clientId,
    serverName: MCP_SERVER_NAME,
    snippetFormat: 'json',
    snippet,
    requiresEnv: [TOKEN_ENV_VAR],
    optionalEnv: [AGENT_INSTANCE_ENV_VAR],
    authentication: 'env-bearer',
    agentIdentity: {
      agentId: identityClientId,
      agentIdHeader: AGENT_ID_HEADER,
      agentInstanceEnvVar: AGENT_INSTANCE_ENV_VAR,
      agentInstanceHeader: AGENT_INSTANCE_HEADER
    },
    agentInstanceGeneration: agentInstanceGenerationPolicy(clientId, options),
    mcpUrl,
    writesTokenValue: false
  };
}

function oauthJsonMcpTemplate(clientId, identityClientId, mcpUrl, snippet, options) {
  return {
    client: clientId,
    serverName: MCP_SERVER_NAME,
    snippetFormat: 'json',
    snippet,
    requiresEnv: [],
    optionalEnv: options?.omitInstanceEnv ? [] : [AGENT_INSTANCE_ENV_VAR],
    authentication: 'oauth',
    agentIdentity: {
      agentId: identityClientId,
      agentIdHeader: AGENT_ID_HEADER,
      agentInstanceEnvVar: AGENT_INSTANCE_ENV_VAR,
      agentInstanceHeader: AGENT_INSTANCE_HEADER
    },
    agentInstanceGeneration: agentInstanceGenerationPolicy(clientId, options),
    mcpUrl,
    writesTokenValue: false
  };
}
