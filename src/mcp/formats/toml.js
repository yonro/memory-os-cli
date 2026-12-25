import path from 'node:path';

import {
  COMMAND_NAME,
  AGENT_ID_HEADER,
  AGENT_INSTANCE_ENV_VAR,
  AGENT_INSTANCE_HEADER,
  MCP_SERVER_NAME,
  TOKEN_ENV_VAR
} from '../../core/constants.js';
import { UsageError } from '../../core/errors.js';
import {
  atomicWriteFile,
  escapeRegExp,
  escapeTomlString,
  fileExists,
  readTextIfExists,
  unescapeTomlString
} from '../../core/runtime.js';
import { knownMcpServerNames } from '../core/names.js';
import { agentInstanceIdentityPath } from '../identity/device.js';

export function codexTomlSnippet(mcpUrl, identity) {
  const agentId = identity?.agentId ?? 'codex';
  const head = `[mcp_servers.${MCP_SERVER_NAME}]
url = "${escapeTomlString(mcpUrl)}"
bearer_token_env_var = "${TOKEN_ENV_VAR}"

[mcp_servers.${MCP_SERVER_NAME}.http_headers]
${AGENT_ID_HEADER} = "${escapeTomlString(agentId)}"
`;
  const agentInstanceId = identity?.agentInstanceId;
  if (agentInstanceId && agentInstanceId !== `\${${AGENT_INSTANCE_ENV_VAR}}`) {
    return `${head}${AGENT_INSTANCE_HEADER} = "${escapeTomlString(agentInstanceId)}"
`;
  }
  return `${head}
[mcp_servers.${MCP_SERVER_NAME}.env_http_headers]
${AGENT_INSTANCE_HEADER} = "${AGENT_INSTANCE_ENV_VAR}"
`;
}

export function grokTomlSnippet(mcpUrl, identity) {
  const agentId = identity?.agentId ?? 'grok';
  const agentInstanceId = identity?.agentInstanceId ?? `\${${AGENT_INSTANCE_ENV_VAR}}`;
  return `[mcp_servers.${MCP_SERVER_NAME}]
url = "${escapeTomlString(mcpUrl)}"
bearer_token_env_var = "${TOKEN_ENV_VAR}"

[mcp_servers.${MCP_SERVER_NAME}.http_headers]
${AGENT_ID_HEADER} = "${escapeTomlString(agentId)}"
${AGENT_INSTANCE_HEADER} = "${escapeTomlString(agentInstanceId)}"
`;
}

function normalizeTomlTableKey(rawHeaderBody) {
  const segments = [];
  let i = 0;
  const len = rawHeaderBody.length;
  while (i < len) {
    while (i < len && /\s/.test(rawHeaderBody[i])) i += 1;
    if (i >= len) break;
    const ch = rawHeaderBody[i];
    if (ch === '"') {
      i += 1;
      let seg = '';
      while (i < len && rawHeaderBody[i] !== '"') {
        if (rawHeaderBody[i] === '\\' && i + 1 < len) {
          seg += rawHeaderBody.slice(i, i + 2);
          i += 2;
        } else {
          seg += rawHeaderBody[i];
          i += 1;
        }
      }
      if (i >= len) return null;
      i += 1;
      segments.push(unescapeTomlString(seg));
    } else if (ch === "'") {
      i += 1;
      let seg = '';
      while (i < len && rawHeaderBody[i] !== "'") {
        seg += rawHeaderBody[i];
        i += 1;
      }
      if (i >= len) return null;
      i += 1;
      segments.push(seg);
    } else {
      let seg = '';
      while (i < len && !/[\s.]/.test(rawHeaderBody[i])) {
        seg += rawHeaderBody[i];
        i += 1;
      }
      if (!seg) return null;
      segments.push(seg);
    }
    while (i < len && /\s/.test(rawHeaderBody[i])) i += 1;
    if (i < len) {
      if (rawHeaderBody[i] !== '.') return null;
      i += 1;
    }
  }
  return segments.length > 0 ? segments.join('.') : null;
}

export function parseTomlTableHeader(line) {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith('[')) return null;
  const isArray = trimmed.startsWith('[[');
  const openLen = isArray ? 2 : 1;
  let i = openLen;
  let inQuote = null;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (inQuote) {
      if (inQuote === '"' && ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      i += 1;
      continue;
    }
    if (!isArray && ch === ']') {
      const rest = trimmed.slice(i + 1).trim();
      if (rest && !rest.startsWith('#')) return null;
      const normalized = normalizeTomlTableKey(trimmed.slice(openLen, i));
      return normalized ? { name: normalized, isArray: false } : null;
    }
    if (isArray && ch === ']' && trimmed[i + 1] === ']') {
      const rest = trimmed.slice(i + 2).trim();
      if (rest && !rest.startsWith('#')) return null;
      const normalized = normalizeTomlTableKey(trimmed.slice(openLen, i));
      return normalized ? { name: normalized, isArray: true } : null;
    }
    i += 1;
  }
  return null;
}

function advanceTomlLineState(line, state) {
  let delim = state.delim;
  let bracketDepth = state.bracketDepth;
  let i = 0;
  while (i < line.length) {
    if (delim) {
      if (delim === '"""' && line[i] === '\\') {
        i += 2;
        continue;
      }
      if (line.startsWith(delim, i)) {
        i += 3;
        while (line[i] === delim[0]) i += 1;
        delim = null;
        continue;
      }
      i += 1;
      continue;
    }
    const ch = line[i];
    if (ch === '#') break;
    if (line.startsWith('"""', i)) {
      delim = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      delim = "'''";
      i += 3;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < line.length && line[i] !== quote) {
        if (quote === '"' && line[i] === '\\') i += 2;
        else i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === '[' || ch === '{') bracketDepth += 1;
    else if (ch === ']' || ch === '}') bracketDepth = Math.max(0, bracketDepth - 1);
    i += 1;
  }
  return { delim, bracketDepth };
}

function scanTomlTables(content) {
  const lines = content.split(/\r?\n/);
  const headers = [];
  const statements = [];
  let state = { delim: null, bracketDepth: 0 };
  let currentTable = '';
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (!state.delim && state.bracketDepth === 0) {
      const parsed = parseTomlTableHeader(line);
      if (parsed) {
        headers.push({ lineIndex: idx, ...parsed });
        currentTable = parsed.isArray ? null : parsed.name;
        continue;
      }
      statements.push({ lineIndex: idx, table: currentTable });
    }
    state = advanceTomlLineState(line, state);
  }
  return { lines, headers, statements };
}

// A server defined without its own table header, e.g. `XMemo = { ... }` under
// `[mcp_servers]` or a root-level `mcp_servers.XMemo.url = ...` dotted key.
// Appending `[mcp_servers.XMemo]` next to it would define the key twice and
// make the whole file invalid TOML, so these layouts are only detected here.
export function inlineTomlMcpServerName(content) {
  const { lines, statements } = scanTomlTables(content);
  for (const name of knownMcpServerNames()) {
    const key = `(?:${escapeRegExp(name)}|"${escapeRegExp(name)}"|'${escapeRegExp(name)}')`;
    const inServersTable = new RegExp(`^\\s*${key}\\s*[=.]`);
    const atRoot = new RegExp(`^\\s*mcp_servers\\s*\\.\\s*${key}\\s*[=.]`);
    for (const statement of statements) {
      const line = lines[statement.lineIndex];
      if ((statement.table === 'mcp_servers' && inServersTable.test(line)) || (statement.table === '' && atRoot.test(line))) {
        return name;
      }
    }
  }
  return undefined;
}

export function existingTomlMcpServerName(content) {
  const { headers } = scanTomlTables(content);
  const names = knownMcpServerNames();
  for (const name of names) {
    const prefix = `mcp_servers.${name}`;
    if (headers.some((h) => h.name === prefix || h.name.startsWith(`${prefix}.`))) {
      return name;
    }
  }
  return undefined;
}

async function writeTomlConfigWithSnippet(configPath, snippet, force = false) {
  let existing = await readTextIfExists(configPath);
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  const normalizedSnippet = eol === '\r\n' ? snippet.replace(/\r?\n/g, '\r\n') : snippet;
  const inlineName = inlineTomlMcpServerName(existing);
  if (inlineName) {
    throw new UsageError(`MCP config already defines mcp_servers.${inlineName} as an inline table or dotted key. Edit ${configPath} manually; adding a [mcp_servers.${MCP_SERVER_NAME}] table would make the file invalid TOML.`);
  }
  const existingName = existingTomlMcpServerName(existing);
  if (existingName) {
    if (existing.replace(/\r\n/g, '\n').includes(snippet.trim())) {
      return { unchanged: true, configPath };
    }
    if (existingName !== MCP_SERVER_NAME && !force) {
      throw new UsageError(`MCP config already contains [mcp_servers.${existingName}]. Edit ${configPath} manually to avoid duplicate server definitions, or use --force to overwrite.`);
    }
    if (existing.trim().length > 0) {
      try {
        await atomicWriteFile(`${configPath}.bak`, existing, { mode: 0o600 });
      } catch {}
    }
    existing = removeTomlServerBlocks(existing, knownMcpServerNames(), eol);
  }

  const prefix = existing.trim().length === 0 ? '' : `${eol}${eol}`;
  await atomicWriteFile(configPath, `${existing.trimEnd()}${prefix}${normalizedSnippet.trimEnd()}${eol}`, { mode: 0o600, followSymlink: true });
  return { written: true, configPath };
}

export async function appendGrokServerConfig(configPath, mcpUrl, identity, force = false) {
  return await writeTomlConfigWithSnippet(configPath, grokTomlSnippet(mcpUrl, identity), force);
}

export async function appendTomlServerConfig(configPath, mcpUrl, identity, force = false) {
  return await writeTomlConfigWithSnippet(configPath, codexTomlSnippet(mcpUrl, identity), force);
}

export async function codexSmokeReport(configPath, env) {
  const configText = await readTextIfExists(configPath);
  const serverBlock = findTomlServerBlock(configText);
  const block = serverBlock.block;
  const mcpUrl = block ? tomlStringValue(block, 'url') : null;
  const bearerTokenEnvVar = block ? tomlStringValue(block, 'bearer_token_env_var') : null;
  const tokenValue = env[TOKEN_ENV_VAR] ?? '';
  const identityPath = agentInstanceIdentityPath(env, 'codex');
  const identityPresent = await fileExists(identityPath);
  const checks = [
    {
      name: 'config_present',
      ok: configText.trim().length > 0,
      required: true,
      detail: configText.trim().length > 0 ? 'found' : 'missing'
    },
    {
      name: 'memory_os_server_present',
      ok: Boolean(block),
      required: true,
      detail: block ? `[mcp_servers.${serverBlock.name}]` : `missing [mcp_servers.${MCP_SERVER_NAME}]`
    },
    {
      name: 'mcp_url_present',
      ok: Boolean(mcpUrl),
      required: true,
      detail: mcpUrl ?? 'missing url'
    },
    {
      name: 'bearer_token_env_var',
      ok: bearerTokenEnvVar === TOKEN_ENV_VAR,
      required: true,
      detail: bearerTokenEnvVar ?? 'missing bearer_token_env_var'
    },
    {
      name: 'token_env_present',
      ok: Boolean(env[TOKEN_ENV_VAR]),
      required: true,
      detail: env[TOKEN_ENV_VAR] ? 'present' : `missing ${TOKEN_ENV_VAR}`
    },
    {
      name: 'token_not_embedded_in_config',
      ok: !tokenValue || !configText.includes(tokenValue),
      required: true,
      detail: 'token value not printed or embedded'
    },
    {
      name: 'agent_instance_identity_file',
      ok: identityPresent,
      required: false,
      detail: identityPresent ? identityPath : `optional; create with ${COMMAND_NAME} mcp add codex --write (${identityPath})`
    }
  ];

  return {
    ok: checks.every((check) => !check.required || check.ok),
    client: 'codex',
    configPath,
    serverName: serverBlock.name ?? MCP_SERVER_NAME,
    mcpUrl,
    tokenEnvVar: TOKEN_ENV_VAR,
    agentInstanceIdPath: identityPath,
    checks
  };
}

export async function removeTomlServerConfig(configPath, options = {}) {
  const existing = await readTextIfExists(configPath);
  if (existing.trim().length === 0) {
    return { removed: false, reason: 'missing' };
  }

  const names = knownMcpServerNames();
  if (!existingTomlMcpServerName(existing)) {
    return { removed: false, reason: inlineTomlMcpServerName(existing) ? 'manual-edit-required' : 'not-found' };
  }

  if (!options.preview) {
    const eol = existing.includes('\r\n') ? '\r\n' : '\n';
    const updated = removeTomlServerBlocks(existing, names, eol);
    await atomicWriteFile(configPath, updated ? `${updated.trimEnd()}${eol}` : '', { mode: 0o600, followSymlink: true });
  }
  return { removed: true };
}

function findTomlServerBlock(content) {
  const name = existingTomlMcpServerName(content);
  return {
    name: name ?? null,
    block: name ? tomlServerBlock(content, name) : ''
  };
}

function tomlServerBlock(content, serverName) {
  const targetHeader = `mcp_servers.${serverName}`;
  const { lines, headers } = scanTomlTables(content);
  const headerIdx = headers.findIndex((h) => !h.isArray && h.name === targetHeader);
  if (headerIdx === -1) return '';
  const startLine = headers[headerIdx].lineIndex + 1;
  const endLine = headerIdx + 1 < headers.length ? headers[headerIdx + 1].lineIndex : lines.length;
  return lines.slice(startLine, endLine).join('\n');
}

function removeTomlServerBlocks(content, names, eol = '\n') {
  const { lines, headers } = scanTomlTables(content);
  const headerMap = new Map(headers.map((h) => [h.lineIndex, h]));
  const result = [];
  let skipping = false;
  let pendingBlankOrComments = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const header = headerMap.get(idx);
    if (header) {
      const nextSkipping = names.some((name) => {
        const prefix = `mcp_servers.${name}`;
        return header.name === prefix || header.name.startsWith(`${prefix}.`);
      });
      if (skipping && !nextSkipping && pendingBlankOrComments.length > 0) {
        const hasComment = pendingBlankOrComments.some((l) => l.trim().startsWith('#'));
        if (hasComment) {
          // Keep the comment that documents the next table, but do not stack
          // its leading blank lines on top of the ones before the removed block.
          const kept = [...pendingBlankOrComments];
          const endsBlank = result.length === 0 || !result[result.length - 1].trim();
          while (endsBlank && kept.length > 0 && !kept[0].trim()) kept.shift();
          result.push(...kept);
        }
      }
      pendingBlankOrComments = [];
      skipping = nextSkipping;
    }
    if (!skipping) {
      result.push(lines[idx]);
    } else if (!header) {
      const trimmed = lines[idx].trim();
      if (!trimmed || trimmed.startsWith('#')) {
        pendingBlankOrComments.push(lines[idx]);
      } else {
        pendingBlankOrComments = [];
      }
    }
  }

  // Blank-line runs elsewhere in the file (for example inside multi-line
  // strings of unrelated tables) are user content and stay untouched.
  return result.join('\n').trimEnd().replace(/\n/g, eol);
}

function tomlStringValue(block, key) {
  const doublePattern = new RegExp(`^\\s*${escapeRegExp(key)}\\s*=\\s*"((?:\\\\.|[^"\\\\])*)"(?:\\s*#.*)?\\s*$`, 'm');
  const doubleMatch = block.match(doublePattern);
  if (doubleMatch) return unescapeTomlString(doubleMatch[1]);
  const singlePattern = new RegExp(`^\\s*${escapeRegExp(key)}\\s*=\\s*'([^']*)'(?:\\s*#.*)?\\s*$`, 'm');
  const singleMatch = block.match(singlePattern);
  return singleMatch ? singleMatch[1] : null;
}
