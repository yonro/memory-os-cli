import { optionValue } from '../core/args.js';
import {
  COMMAND_NAME,
  DEFAULT_PROXY_HOST,
  MCP_SERVER_NAME,
  PRODUCT_NAME,
  TOKEN_ENV_VAR
} from '../core/constants.js';
import { UsageError } from '../core/errors.js';
import { writeLine } from '../core/io.js';
import {
  resolveClientId,
  supportedSetupClientIds as registrySupportedSetupClientIds,
  usesClientOAuth
} from '../clients/registry.js';
import { mcpCopilotOAuthTemplate, mcpLocalProxyTemplate } from '../mcp/core/templates.js';
import { defaultCopilotConfigPath } from '../mcp/identity/paths.js';
import { profileClientConfig } from '../config/profile.js';

export function supportedSetupClientIds(_mcpClients) {
  return registrySupportedSetupClientIds();
}

export function positionalClientArg(args, mcpClients) {
  const candidate = args[0];
  if (!candidate || candidate.startsWith('-')) {
    return null;
  }

  return normalizeSetupClientId(candidate, mcpClients);
}

export function normalizeSetupClientId(candidate, _mcpClients) {
  if (!candidate) {
    return null;
  }

  const normalized = resolveClientId(candidate);
  if (!normalized) {
    throw new UsageError(`Unsupported setup client: ${candidate}. Supported clients: ${supportedSetupClientIds().join(', ')}.`);
  }

  return normalized;
}

export function clientSetupPlan(clientId, client, mcpUrl, env, identity, options = {}) {
  const isOAuth = (usesClientOAuth(clientId) && options.auth !== 'key')
    || (options.auth === 'oauth' && Array.isArray(client?.mcp?.supportsAuthMode) && client.mcp.supportsAuthMode.includes('oauth'));
  const baseAuth = client?.mcp?.authentication ?? client?.authentication ?? 'env-bearer';
  const omitHeaders = Boolean(client?.mcp?.omitIdentityHeaders)
    || (options.auth === 'oauth' && Boolean(client?.mcp?.omitIdentityHeadersOnOAuth));
  return {
    id: clientId,
    label: client.label,
    configKind: client.configKind,
    configPath: client.defaultConfigPath(env),
    serverName: MCP_SERVER_NAME,
    mcpUrl,
    tokenEnvVar: isOAuth ? null : TOKEN_ENV_VAR,
    authentication: isOAuth ? 'oauth' : (baseAuth === 'oauth' ? 'env-bearer' : baseAuth),
    agentId: identity.agentId,
    agentInstanceId: omitHeaders ? null : identity.agentInstanceId,
    agentInstanceIdPath: omitHeaders ? null : identity.path,
    writesTokenValue: false,
    written: false,
    pluginId: client?.pluginId ?? null
  };
}

export function copilotSetupPlan(mcpUrl, proxyPort, env, options = {}) {
  if (options.auth === 'oauth') {
    const template = mcpCopilotOAuthTemplate('copilot-cli', mcpUrl);
    return {
      id: 'copilot-cli',
      label: 'Copilot CLI',
      configKind: 'json',
      configPath: defaultCopilotConfigPath(env),
      serverName: template.serverName,
      mcpUrl,
      authentication: 'oauth',
      authMode: 'oauth',
      tokenEnvVar: null,
      requiresCredential: [],
      requiresLocalCommand: null,
      template: template.snippet,
      agentId: template.agentIdentity.agentId,
      writesTokenValue: false,
      writeSupported: true,
      written: false
    };
  }
  const proxyUrl = `http://${DEFAULT_PROXY_HOST}:${proxyPort}/mcp`;
  const template = mcpLocalProxyTemplate('copilot-cli', proxyUrl);
  return {
    id: 'copilot-cli',
    label: 'Copilot CLI',
    configKind: 'local-proxy',
    configPath: defaultCopilotConfigPath(env),
    serverName: template.serverName,
    mcpUrl,
    proxyUrl,
    authentication: 'local-proxy',
    authMode: 'local-proxy',
    tokenEnvVar: TOKEN_ENV_VAR,
    requiresCredential: template.requiresCredential,
    requiresLocalCommand: template.requiresLocalCommand,
    template: template.snippet,
    agentId: template.agentIdentity.agentId,
    writesTokenValue: false,
    writeSupported: true,
    written: false
  };
}

export function writeSetupSummary(plan, io) {
  writeLine(io.stdout, `${PRODUCT_NAME} setup discovery: ${plan.baseUrl}`);
  writeLine(io.stdout, `  API: ${plan.apiBase}`);
  writeLine(io.stdout, `  MCP: ${plan.mcpUrl}`);
  writeLine(io.stdout, `  Guide: ${plan.guideUrl}`);
  if (plan.docsUrl) {
    writeLine(io.stdout, `  Docs: ${plan.docsUrl}`);
  }
  if (plan.tokenPortalUrl) {
    writeLine(io.stdout, `  Token portal: ${plan.tokenPortalUrl}`);
  }
  writeLine(io.stdout, `  Token env var: ${plan.tokenEnvVar}`);
  writeLine(io.stdout, `  Onboarding ready: ${plan.onboardingReady === null ? 'unknown' : plan.onboardingReady}`);
  writeLine(io.stdout, 'Privacy: telemetry disabled; no token sent; generated config references env vars only.');

  if (plan.boundaries.adminRequired.length > 0) {
    writeLine(io.stdout, `Admin-only actions: ${plan.boundaries.adminRequired.join(', ')}`);
  }

  if (plan.detectedClients) {
    writeLine(io.stdout, '');
    if (plan.detectedClients.length === 0) {
      writeLine(io.stdout, 'No local IDE or CLI client configurations were detected.');
      writeLine(io.stdout, `Run \`${COMMAND_NAME} setup <client>\` to configure a client manually.`);
    } else {
      writeLine(io.stdout, `Auto-detected ${plan.detectedClients.length} client(s):`);
      for (const client of plan.detectedClients) {
        writeLine(io.stdout, `  [${client.written ? '✔' : ' '}] ${client.label}`);
        writeLine(io.stdout, `      Config: ${client.configPath}`);
        writeLine(io.stdout, `      Agent ID: ${client.agentId}`);
      }
      if (plan.detectedClients.some(c => c.written)) {
        writeLine(io.stdout, '');
        writeLine(io.stdout, 'Successfully applied XMemo MCP configuration to all detected clients!');
        writeLine(io.stdout, 'Restart your IDEs or reload their MCP configurations to apply the changes.');
      } else {
        writeLine(io.stdout, '');
        writeLine(io.stdout, `Run \`${COMMAND_NAME} setup --all --write\` to write configurations for all detected clients.`);
      }
    }
    return;
  }

  if (plan.selectedClient) {
    writeLine(io.stdout, '');
    writeLine(io.stdout, `Selected client: ${plan.selectedClient.label}`);
    if (plan.selectedClient.id === 'openclaw') {
      writeLine(io.stdout, `  Setup kind: ${plan.selectedClient.configKind}`);
      writeLine(io.stdout, `  Setup mode: ${plan.selectedClient.setupMode}`);
      writeLine(io.stdout, `  Plugin: ${plan.selectedClient.nativePlugin.package}`);
      writeLine(io.stdout, `  Plugin installed: ${plan.selectedClient.nativePlugin.installed}`);
      if (!plan.selectedClient.skill.skipped) {
        writeLine(io.stdout, `  Skill: ${plan.selectedClient.skill.ref}`);
        writeLine(io.stdout, `  Skill installed: ${plan.selectedClient.skill.installed}`);
      }
      writeLine(io.stdout, `  Credential source: ${plan.selectedClient.status?.credentialSource ?? plan.selectedClient.credential.source}`);
      writeLine(io.stdout, `  Connected: ${plan.selectedClient.status?.connected ?? 'unknown'}`);
      writeLine(io.stdout, `  Hosted MCP fallback: ${plan.selectedClient.mcp.enabled ? 'enabled' : 'not installed'}`);
      if (plan.selectedClient.mcp.enabled) {
        writeLine(io.stdout, `  MCP written: ${plan.selectedClient.mcp.written}`);
        writeLine(io.stdout, `  MCP note: ${plan.selectedClient.mcp.note}`);
      }
      if (!plan.selectedClient.credential.ready) {
        writeLine(io.stdout, `  Next credential step: ${COMMAND_NAME} login`);
      }
      if (plan.selectedClient.dryRun) {
        writeLine(io.stdout, '  Dry run commands:');
        if (!plan.selectedClient.nativePlugin.skipped) {
          writeLine(io.stdout, `    ${plan.selectedClient.nativePlugin.command}`);
        }
        if (!plan.selectedClient.skill.skipped) {
          writeLine(io.stdout, `    ${plan.selectedClient.skill.command}`);
        }
        if (plan.selectedClient.mcp.enabled) {
          writeLine(io.stdout, `    ${plan.selectedClient.mcp.command}`);
        }
      }
      return;
    }
    if (plan.selectedClient.id === 'hermes') {
      writeLine(io.stdout, `  Setup kind: ${plan.selectedClient.configKind}`);
      writeLine(io.stdout, `  Setup mode: ${plan.selectedClient.setupMode}`);
      writeLine(io.stdout, `  Config path: ${plan.selectedClient.configPath}`);
      writeLine(io.stdout, `  Hermes home: ${plan.selectedClient.hermesHome}`);
      writeLine(io.stdout, `  Hermes env: ${plan.selectedClient.hermesEnvPath}`);
      writeLine(io.stdout, `  Credential ready: ${plan.selectedClient.credential.ready}`);
      writeLine(io.stdout, `  Credential source: ${plan.selectedClient.credential.source}`);
      writeLine(io.stdout, `  Hermes env synced: ${plan.selectedClient.credential.hermesEnvSynced}`);
      writeLine(io.stdout, `  Shared credential backfilled: ${plan.selectedClient.credential.sharedCredentialBackfilled}`);
      if (plan.selectedClient.nativePlugin.route) {
        writeLine(io.stdout, `  Native plugin route: ${plan.selectedClient.nativePlugin.route}`);
      }
      writeLine(io.stdout, `  Native plugin package: ${plan.selectedClient.nativePlugin.package}`);
      writeLine(io.stdout, `  Native plugin installed: ${plan.selectedClient.nativePlugin.installed}`);
      writeLine(io.stdout, `  Native plugin skipped: ${plan.selectedClient.nativePlugin.skipped}`);
      writeLine(io.stdout, `  Native plugin note: ${plan.selectedClient.nativePlugin.note}`);
      writeLine(io.stdout, `  Hosted MCP fallback: ${plan.selectedClient.mcp.enabled ? 'enabled' : 'not installed'}`);
      writeLine(io.stdout, `  MCP written: ${plan.selectedClient.mcp.written}`);
      writeLine(io.stdout, `  MCP note: ${plan.selectedClient.mcp.note}`);
      writeLine(io.stdout, `  Token value embedded in MCP config: ${plan.selectedClient.tokenValueEmbeddedInMcpConfig}`);
      if (!plan.selectedClient.credential.ready) {
        writeLine(io.stdout, `  Next credential step: ${COMMAND_NAME} login`);
      }
      if (plan.selectedClient.dryRun) {
        writeLine(io.stdout, '  Dry run actions:');
        if (!plan.selectedClient.nativePlugin.skipped) {
          writeLine(io.stdout, `    ${plan.selectedClient.nativePlugin.installCommand}`);
          if (plan.selectedClient.nativePlugin.activateCommand) {
            writeLine(io.stdout, `    ${plan.selectedClient.nativePlugin.activateCommand}`);
          }
        }
        writeLine(io.stdout, `    sync XMemo credential to ${plan.selectedClient.hermesEnvPath}`);
        if (plan.selectedClient.mcp.enabled) {
          writeLine(io.stdout, `    write Hermes MCP config to ${plan.selectedClient.configPath}`);
        }
      }
      return;
    }
    writeLine(io.stdout, `  Config path: ${plan.selectedClient.configPath}`);
    writeLine(io.stdout, `  Written: ${plan.selectedClient.written}`);
    writeLine(io.stdout, `  Token value embedded: ${plan.selectedClient.writesTokenValue}`);
    writeLine(io.stdout, `  Agent ID: ${plan.selectedClient.agentId}`);
    if (plan.selectedClient.agentInstanceIdPath) {
      writeLine(io.stdout, `  Agent instance ID stored: ${plan.selectedClient.agentInstanceIdPath}`);
    }
    if (plan.selectedClient.pluginId) {
      writeLine(io.stdout, `  Plugin available: ${COMMAND_NAME} plugin install ${plan.selectedClient.pluginId}`);
    }
    if (plan.selectedClient.id === 'copilot-cli' && plan.selectedClient.authentication === 'oauth') {
      writeLine(io.stdout, '  Authentication: oauth');
      writeLine(io.stdout, `  MCP URL: ${plan.selectedClient.mcpUrl}`);
      if (plan.selectedClient.written) {
        writeLine(io.stdout, '');
        writeLine(io.stdout, '💡 Next steps for Copilot CLI (OAuth):');
        writeLine(io.stdout, '  1. Open or restart GitHub Copilot CLI to load ~/.copilot/mcp-config.json.');
        writeLine(io.stdout, '  2. Complete the browser OAuth prompt when Copilot connects to XMemo MCP (no local proxy or XMEMO_KEY required).');
      } else {
        writeLine(io.stdout, '  MCP template:');
        writeLine(io.stdout, JSON.stringify(plan.selectedClient.template, null, 2));
        writeLine(io.stdout, `  Next: ${COMMAND_NAME} setup copilot --auth oauth --url ${plan.baseUrl}`);
      }
      return;
    }
    if (plan.selectedClient.configKind === 'local-proxy') {
      writeLine(io.stdout, `  Local proxy: ${plan.selectedClient.requiresLocalCommand}`);
      if (plan.selectedClient.written) {
        writeLine(io.stdout, `  Next: keep \`${plan.selectedClient.requiresLocalCommand}\` running while you use Copilot CLI.`);
        writeLine(io.stdout, '  If Copilot CLI is already open, reload MCP config or restart Copilot CLI.');
      } else {
        writeLine(io.stdout, '  MCP template:');
        writeLine(io.stdout, JSON.stringify(plan.selectedClient.template, null, 2));
        writeLine(io.stdout, `  Next: ${COMMAND_NAME} setup copilot --url ${plan.baseUrl}`);
      }
      return;
    }
    if (plan.selectedClient.behaviorProfile) {
      const profile = plan.selectedClient.behaviorProfile;
      const profileClient = profileClientConfig(profile.client);
      if (profile.isHomeTarget) {
        writeLine(io.stdout, `  Behavior profile target: ${profile.targetPath} (home directory, outside a repository)`);
      } else {
        writeLine(io.stdout, `  Behavior profile target: ${profile.targetPath}`);
      }
      writeLine(io.stdout, `  Behavior profile client: ${profileClient?.label ?? profile.client}`);
      writeLine(io.stdout, `  Behavior profile installed: ${profile.written}`);
      writeLine(io.stdout, `  Behavior profile changed: ${profile.changed}`);
      if (profile.backupPath) {
        writeLine(io.stdout, `  Behavior profile backup: ${profile.backupPath}`);
      }
      if (!profile.written) {
        if (profile.block) {
          writeLine(io.stdout, '');
          writeLine(io.stdout, '  Behavior profile block:');
          for (const line of profile.block.trimEnd().split('\n')) {
            writeLine(io.stdout, `    ${line}`);
          }
        }
        if (profile.diff) {
          writeLine(io.stdout, '');
          writeLine(io.stdout, '  Behavior profile diff:');
          for (const line of profile.diff.trimEnd().split('\n')) {
            writeLine(io.stdout, `    ${line}`);
          }
        }
        writeLine(io.stdout, '');
        writeLine(io.stdout, `  Profile preview: ${COMMAND_NAME} profile install ${profile.client} --target ${profile.targetPath} --dry-run`);
      }
    }
    if (plan.selectedClient.written) {
      writeLine(io.stdout, '');
      const cid = plan.selectedClient.id;
      if (cid === 'opencode') {
        writeLine(io.stdout, '💡 Next steps for OpenCode:');
        writeLine(io.stdout, '  1. Open or restart OpenCode.');
        writeLine(io.stdout, '  2. Trigger any XMemo tool call, or manually run `opencode mcp auth XMemo` in your terminal.');
        writeLine(io.stdout, '  3. A browser window will automatically pop up requesting XMemo OAuth authorization.');
        writeLine(io.stdout, '  4. Log in or register on the webpage, then click "Authorize" to link OpenCode.');
      } else if (cid === 'qwen') {
        writeLine(io.stdout, '💡 Next steps for Qwen:');
        writeLine(io.stdout, '  1. Open or restart Qwen.');
        writeLine(io.stdout, '  2. When Qwen connects to XMemo MCP, a browser window will automatically pop up requesting OAuth authorization.');
        writeLine(io.stdout, '  3. Follow the page prompts to sign in and click "Authorize" to link Qwen.');
      } else if (cid === 'trae' || cid === 'trae-solo') {
        writeLine(io.stdout, `💡 Next steps for ${plan.selectedClient.label}:`);
        writeLine(io.stdout, `  1. Restart ${plan.selectedClient.label} to load the new MCP configuration.`);
        writeLine(io.stdout, `  2. Make sure the ${TOKEN_ENV_VAR} environment variable is set in your user environment.`);
        if (plan.tokenPortalUrl) {
          writeLine(io.stdout, `     (Token portal: ${plan.tokenPortalUrl})`);
        }
      } else if (cid === 'kimi-code') {
        writeLine(io.stdout, `💡 Next steps for ${plan.selectedClient.label}:`);
        writeLine(io.stdout, '  1. Restart Kimi Code to load the new MCP configuration.');
        writeLine(io.stdout, `  2. Make sure ${TOKEN_ENV_VAR} is exported in the SAME environment that starts Kimi Code.`);
        writeLine(io.stdout, `     Kimi Code reads the token from process.env['${TOKEN_ENV_VAR}'] via bearerTokenEnvVar.`);
        writeLine(io.stdout, `     Example (PowerShell): $env:${TOKEN_ENV_VAR}='<your-token>'; kimi`);
        writeLine(io.stdout, `     Example (bash):       export ${TOKEN_ENV_VAR}=<your-token> && kimi`);
        if (plan.tokenPortalUrl) {
          writeLine(io.stdout, `     (Token portal: ${plan.tokenPortalUrl})`);
        }
      } else if (cid === 'muse-code') {
        writeLine(io.stdout, `💡 Next steps for ${plan.selectedClient.label}:`);
        writeLine(io.stdout, '  1. Run `muse mcp login XMemo` in an external terminal to complete OAuth authorization.');
        writeLine(io.stdout, '  2. Restart Muse to load the new MCP configuration.');
        writeLine(io.stdout, '  Note: Run setup and login from an external terminal, not inside a Muse session (Muse sandboxes file edits).');
      } else if (plan.selectedClient.authentication === 'oauth' || (usesClientOAuth(cid) && plan.selectedClient.authentication !== 'env-bearer')) {
        writeLine(io.stdout, `💡 Next steps for ${plan.selectedClient.label}:`);
        writeLine(io.stdout, '  1. When the agent starts or first makes an XMemo tool call, a browser window will automatically pop up requesting OAuth authorization.');
        writeLine(io.stdout, '  2. Follow the page prompts to sign in and click "Authorize".');
      } else {
        writeLine(io.stdout, `💡 Next steps for ${plan.selectedClient.label}:`);
        writeLine(io.stdout, '  1. Restart your editor/client to load the new MCP configuration.');
        writeLine(io.stdout, `  2. Make sure the ${TOKEN_ENV_VAR} environment variable is set in your user environment.`);
        if (plan.tokenPortalUrl) {
          writeLine(io.stdout, `     (Token portal: ${plan.tokenPortalUrl})`);
        }
      }
    } else {
      writeLine(io.stdout, `  Next: ${COMMAND_NAME} setup ${plan.selectedClient.id} --url ${plan.baseUrl}`);
    }
    return;
  }

  writeLine(io.stdout, '');
  writeLine(io.stdout, 'Next steps:');
  writeLine(io.stdout, `  1. Create a scoped token in the token portal and store it in ${plan.tokenEnvVar}.`);
  writeLine(io.stdout, `  2. Configure a client, for example: ${COMMAND_NAME} setup codex --url ${plan.baseUrl}`);
  writeLine(io.stdout, `  3. Run ${COMMAND_NAME} status to smoke-test the service without sending the token.`);
}

export function writeSetupHelp(io) {
  writeLine(io.stdout, 'Setup commands:');
  writeLine(io.stdout, `  ${COMMAND_NAME} setup --all [--write] [--profile] [--force]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} setup <client-id> [--url <url>] [--no-profile] [--yes] [--json] [--force]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} setup openclaw [--with-mcp|--mcp-only] [--no-skill] [--dry-run] [--force] [--json]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} setup hermes [--with-mcp|--mcp-only] [--no-plugin] [--hermes-home <path>]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} setup kiro [--auth oauth|key]`);
  writeLine(io.stdout, '');
  writeLine(io.stdout, 'Configure XMemo MCP servers and agent behavior profiles.');
  return 0;
}

