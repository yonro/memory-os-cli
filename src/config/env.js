import { hasFlag, optionValue } from '../core/args.js';
import { assertServiceOrigin } from '../api/client.js';
import { baseUrlOption } from '../network/base-url.js';
import {
  AGENT_ID_ENV_VAR,
  AGENT_INSTANCE_ENV_VAR,
  COMMAND_NAME,
  PRODUCT_NAME,
  TOKEN_ENV_VAR
} from '../core/constants.js';
import { UsageError } from '../core/errors.js';
import { writeLine } from '../core/io.js';

const SUPPORTED_SHELLS = new Set(['bash', 'sh', 'zsh', 'powershell', 'pwsh', 'cmd', 'fish']);

function psSingleQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function posixSingleQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function posixDoubleQuote(value) {
  return `"${String(value).replace(/[\\"$`!]/g, '\\$&')}"`;
}

function cmdDoubleQuote(value) {
  return `"${String(value).replace(/"/g, '""').replace(/%/g, '%%')}"`;
}

export function envCommand(args, io) {
  const isExampleFlag = hasFlag(args, '--example');
  const subcommand = isExampleFlag ? 'example' : (args[0] ?? 'help');
  if (!isExampleFlag && (subcommand === 'help' || subcommand === '--help' || subcommand === '-h' || subcommand.startsWith('-') || hasFlag(args, '--help') || hasFlag(args, '-h'))) {
    if (hasFlag(args, '--json')) {
      writeLine(io.stdout, JSON.stringify({
        schemaVersion: '1',
        ok: true,
        command: 'env',
        data: {
          subcommands: ['example']
        },
        error: null
      }, null, 2));
      return 0;
    }
    writeLine(io.stdout, 'Env commands:');
    writeLine(io.stdout, `  ${COMMAND_NAME} env example [--shell bash|zsh|fish|powershell|cmd] [--base-url <url>] [--json]`);
    return 0;
  }
  if (hasFlag(args, '--help') || hasFlag(args, '-h')) {
    writeLine(io.stdout, 'Env commands:');
    writeLine(io.stdout, `  ${COMMAND_NAME} env example [--shell bash|zsh|fish|powershell|cmd] [--base-url <url>] [--json]`);
    return 0;
  }
  if (subcommand !== 'example') {
    throw new UsageError(`Unknown env command: ${subcommand}`);
  }

  const optionSlice = isExampleFlag ? args.filter((a) => a !== '--example') : args.slice(1);
  const baseUrl = assertServiceOrigin(baseUrlOption(optionSlice, io.env));
  const outputJson = hasFlag(args, '--json');
  const rawShell = optionValue(args, '--shell') ?? (process.platform === 'win32' ? 'powershell' : 'bash');
  const shell = rawShell.toLowerCase();
  if (!SUPPORTED_SHELLS.has(shell)) {
    throw new UsageError(`Unsupported --shell "${rawShell}". Supported shells: bash, sh, zsh, fish, powershell, pwsh, cmd.`);
  }

  const placeholder = '<paste-token-from-your-secret-store>';
  const payload = {
    XMEMO_URL: baseUrl,
    XMEMO_BASE_URL: baseUrl,
    MEMORY_OS_URL: baseUrl,
    MEMORY_OS_BASE_URL: baseUrl,
    [TOKEN_ENV_VAR]: placeholder,
    [AGENT_ID_ENV_VAR]: '<agent-family>',
    [AGENT_INSTANCE_ENV_VAR]: '<stable-random-id-for-this-local-agent>'
  };

  if (outputJson) {
    writeLine(io.stdout, JSON.stringify(payload, null, 2));
    return 0;
  }

  if (shell === 'powershell' || shell === 'pwsh') {
    for (const [key, val] of Object.entries(payload)) {
      writeLine(io.stdout, `[Environment]::SetEnvironmentVariable(${psSingleQuote(key)}, ${psSingleQuote(val)}, 'User')`);
    }
  } else if (shell === 'cmd') {
    for (const [key, val] of Object.entries(payload)) {
      writeLine(io.stdout, `setx ${key} ${cmdDoubleQuote(val)}`);
    }
  } else if (shell === 'fish') {
    for (const [key, val] of Object.entries(payload)) {
      writeLine(io.stdout, `set -gx ${key} ${posixSingleQuote(val)}`);
    }
  } else {
    for (const [key, val] of Object.entries(payload)) {
      writeLine(io.stdout, `export ${key}=${posixDoubleQuote(val)}`);
    }
  }
  return 0;
}

export function writePrivacy(io, options = {}) {
  const isJson = options.json ?? false;
  if (isJson) {
    writeLine(io.stdout, JSON.stringify({
      schemaVersion: '1',
      ok: true,
      command: 'privacy',
      data: {
        telemetry: false,
        tokenInStatus: false,
        mcpTokensEmbedded: false,
        agentInstanceIdSecret: false,
        credentialStorage: 'user-config-directory',
        plaintextStorageRequiresConsent: true
      },
      error: null
    }, null, 2));
    return;
  }
  writeLine(io.stdout, `${PRODUCT_NAME} CLI privacy and security defaults:`);
  writeLine(io.stdout, '- No telemetry or analytics.');
  writeLine(io.stdout, '- `status` does not send tokens.');
  writeLine(io.stdout, `- MCP configs reference ${TOKEN_ENV_VAR}; token values are not embedded.`);
  writeLine(io.stdout, `- Agent instance IDs are non-secret and stored in user-scoped config outside git.`);
  writeLine(io.stdout, '- `login` and `token add` store credentials in the user-scoped XMemo CLI config directory.');
  writeLine(io.stdout, '- Legacy `token set` plaintext storage requires explicit --allow-plaintext.');
  writeLine(io.stdout, '- npm publishing is restricted by package.json files whitelist.');
}
