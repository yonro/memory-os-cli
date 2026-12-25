import {
  AGENT_INSTANCE_ENV_VAR,
  MCP_SERVER_NAME,
  TOKEN_ENV_VAR
} from '../../core/constants.js';
import { UsageError } from '../../core/errors.js';
import {
  atomicWriteFile,
  escapeTomlString,
  readTextIfExists
} from '../../core/runtime.js';
import { knownMcpServerNames } from '../core/names.js';
import { envReferenceIdentity } from '../identity/device.js';

function quoteYamlScalar(value) {
  return `"${escapeTomlString(String(value ?? ''))}"`;
}

function buildIndentedServerEntry(mcpUrl, identity, baseIndent = 2) {
  const pad = (level) => ' '.repeat(baseIndent * level);
  const step = Math.max(2, baseIndent);
  const p1 = ' '.repeat(baseIndent);
  const p2 = ' '.repeat(baseIndent + step);
  const p3 = ' '.repeat(baseIndent + step * 2);
  const resolvedIdentity = identity ?? envReferenceIdentity('hermes');
  return `${p1}${MCP_SERVER_NAME}:
${p2}command: npx
${p2}args:
${p3}- -y
${p3}- mcp-remote
${p3}- ${quoteYamlScalar(mcpUrl)}
${p3}- --header
${p3}- "Authorization:Bearer \${${TOKEN_ENV_VAR}}"
${p3}- --header
${p3}- ${quoteYamlScalar(`X-Memory-OS-Agent-ID:${resolvedIdentity.agentId}`)}
${p3}- --header
${p3}- "X-Memory-OS-Agent-Instance-ID:\${${AGENT_INSTANCE_ENV_VAR}}"
${p2}env:
${p3}${TOKEN_ENV_VAR}: "\${env:${TOKEN_ENV_VAR}}"
${p3}${AGENT_INSTANCE_ENV_VAR}: ${quoteYamlScalar(resolvedIdentity.agentInstanceId)}`;
}

export function hermesYamlSnippet(mcpUrl, identity = envReferenceIdentity('hermes')) {
  return `mcp_servers:\n${buildIndentedServerEntry(mcpUrl, identity, 2)}\n`;
}

function stripYamlLineComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'" && line[i + 1] === "'") { i += 1; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function indentOfContent(line) {
  const withoutComment = stripYamlLineComment(line);
  if (!withoutComment.trim()) return null;
  const match = withoutComment.match(/^(\s*)\S/);
  return match ? match[1].length : null;
}

function findMcpServersSection(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    // A UTF-8 BOM or a quoted key must not hide an existing section, or a
    // second top-level mcp_servers key would be appended (invalid YAML).
    const raw = i === 0 ? lines[i].replace(/^\uFEFF/, '') : lines[i];
    const clean = stripYamlLineComment(raw).trimEnd();
    const match = clean.match(/^(\s*)(?:mcp_servers|"mcp_servers"|'mcp_servers'):\s*(.*)$/);
    if (match && match[1].length === 0) {
      return { index: i, trailing: match[2].trim() };
    }
  }
  return null;
}

function matchesYamlServerKey(cleanTrim, name) {
  for (const candidate of [name, `"${name}"`, `'${name}'`]) {
    if (cleanTrim === `${candidate}:` || cleanTrim.startsWith(`${candidate}: `) || cleanTrim.startsWith(`${candidate}:\t`)) {
      return true;
    }
  }
  return false;
}

export function hasHermesYamlMcpServer(content) {
  const lines = content.split(/\r?\n/);
  const section = findMcpServersSection(lines);
  if (!section || section.trailing) return false;
  const names = knownMcpServerNames();
  let childIndent = null;
  for (let i = section.index + 1; i < lines.length; i += 1) {
    const indent = indentOfContent(lines[i]);
    if (indent === null) continue;
    if (indent === 0) break;
    if (childIndent === null) childIndent = indent;
    if (indent === childIndent) {
      const cleanTrim = stripYamlLineComment(lines[i]).trim();
      if (names.some((name) => matchesYamlServerKey(cleanTrim, name))) {
        return true;
      }
    }
  }
  return false;
}

function removeFromLines(lines, names) {
  const section = findMcpServersSection(lines);
  if (!section) {
    return { removed: false, reason: 'not-found', lines };
  }
  if (section.trailing && section.trailing !== '{}' && section.trailing !== 'null' && section.trailing !== '~') {
    if (/[\{\[]/.test(section.trailing)) {
      return { removed: false, reason: 'manual-edit-required', lines };
    }
  }
  if (section.trailing === '{}' || section.trailing === 'null' || section.trailing === '~') {
    return { removed: false, reason: 'not-found', lines };
  }

  let serverBaseIndent = null;
  for (let i = section.index + 1; i < lines.length; i += 1) {
    const ind = indentOfContent(lines[i]);
    if (ind === null) continue;
    if (ind === 0) break;
    serverBaseIndent = ind;
    break;
  }
  if (serverBaseIndent === null) {
    return { removed: false, reason: 'not-found', lines };
  }

  const working = [...lines];
  let removed = false;
  let existingNamesFound = [];
  let index = section.index + 1;
  while (index < working.length) {
    const lineIndent = indentOfContent(working[index]);
    if (lineIndent === null) {
      index += 1;
      continue;
    }
    if (lineIndent < serverBaseIndent) {
      break;
    }
    if (lineIndent === serverBaseIndent) {
      const cleanTrim = stripYamlLineComment(working[index]).trim();
      const matchedName = names.find((name) => matchesYamlServerKey(cleanTrim, name));
      if (matchedName) {
        if (hasUnbalancedFlow(stripYamlLineComment(working[index]))) {
          return { removed: false, reason: 'manual-edit-required', lines };
        }
        existingNamesFound.push(matchedName);
        const start = index;
        let lastBodyEnd = index + 1;
        for (let scan = index + 1; scan < working.length; scan += 1) {
          const nextIndent = indentOfContent(working[scan]);
          if (nextIndent === null) continue;
          if (nextIndent <= serverBaseIndent) break;
          lastBodyEnd = scan + 1;
        }
        let end = lastBodyEnd;
        while (end < working.length && !working[end].trim()) {
          end += 1;
        }
        working.splice(start, end - start);
        removed = true;
        index = start;
        continue;
      }
    }
    index += 1;
  }

  return { removed, reason: removed ? null : 'not-found', lines: working, existingNamesFound, serverBaseIndent };
}

export async function removeHermesMcpConfig(configPath, options = {}) {
  const existing = await readTextIfExists(configPath);
  if (existing.trim().length === 0) {
    return { removed: false, reason: 'missing' };
  }

  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  const result = removeFromLines(existing.split(/\r?\n/), knownMcpServerNames());
  if (!result.removed) {
    return { removed: false, reason: result.reason };
  }

  if (!options.preview) {
    // removeFromLines already drops the blank lines that trailed the removed
    // entry; blank-line runs elsewhere (for example in block scalars) are kept.
    const updated = result.lines.join('\n').trimEnd().replace(/\n/g, eol);
    await atomicWriteFile(configPath, updated ? `${updated}${eol}` : '', { mode: 0o600, followSymlink: true });
  }
  return { removed: true };
}

function hasUnbalancedFlow(line) {
  const flowChars = line.replace(/[^\{\}\[\]\(\)]/g, '');
  const pairs = { ')': '(', '}': '{', ']': '[' };
  let depth = 0;
  for (const char of flowChars) {
    if (Object.values(pairs).includes(char)) {
      depth += 1;
    } else if (pairs[char]) {
      depth -= 1;
      if (depth < 0) {
        return true;
      }
    }
  }
  return depth !== 0;
}

export async function mergeHermesMcpConfig(configPath, mcpUrl, identity, force = false) {
  const existing = await readTextIfExists(configPath);
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';

  if (existing.trim().length === 0) {
    await atomicWriteFile(configPath, hermesYamlSnippet(mcpUrl, identity).replace(/\n/g, eol), { mode: 0o600, followSymlink: true });
    return { written: true, configPath };
  }

  let lines = existing.split(/\r?\n/);
  const removal = removeFromLines(lines, knownMcpServerNames());
  if (removal.reason === 'manual-edit-required') {
    throw new UsageError(`Flow-style mcp_servers in ${configPath} cannot be modified automatically. Edit ${configPath} manually.`);
  }
  if (removal.removed) {
    const conflictingName = removal.existingNamesFound.find((n) => n !== MCP_SERVER_NAME);
    if (conflictingName && !force) {
      throw new UsageError(`MCP config already contains ${conflictingName} in mcp_servers. Edit ${configPath} manually to avoid duplicate server definitions, or use --force to overwrite.`);
    }
    try {
      await atomicWriteFile(`${configPath}.bak`, existing, { mode: 0o600 });
    } catch {}
    lines = removal.lines;
  }

  const section = findMcpServersSection(lines);
  if (section) {
    if (section.trailing && section.trailing !== '{}' && section.trailing !== 'null' && section.trailing !== '~') {
      throw new UsageError(`Flow-style mcp_servers in ${configPath} cannot be modified automatically. Edit ${configPath} manually.`);
    }
    let childIndent = removal.serverBaseIndent ?? null;
    if (childIndent === null && !section.trailing) {
      for (let i = section.index + 1; i < lines.length; i += 1) {
        const ind = indentOfContent(lines[i]);
        if (ind === null) continue;
        if (ind === 0) break;
        childIndent = ind;
        break;
      }
    }
    const effectiveIndent = childIndent ?? 2;
    const entryLines = buildIndentedServerEntry(mcpUrl, identity, effectiveIndent).split('\n');
    if (section.trailing === '{}' || section.trailing === 'null' || section.trailing === '~') {
      const commentIdx = lines[section.index].indexOf('#');
      const preservedComment = commentIdx !== -1 ? ` ${lines[section.index].slice(commentIdx).trim()}` : '';
      lines[section.index] = `mcp_servers:${preservedComment}`;
    }
    lines.splice(section.index + 1, 0, ...entryLines);
    const updated = `${lines.join('\n').replace(/\n*$/, '')}\n`.replace(/\n/g, eol);
    await atomicWriteFile(configPath, updated, { mode: 0o600, followSymlink: true });
    return { written: true, configPath };
  }

  const snippet = hermesYamlSnippet(mcpUrl, identity);
  const merged = `${existing.replace(/\r?\n/g, '\n').trimEnd()}\n\n${snippet}`.replace(/\n/g, eol);
  await atomicWriteFile(configPath, merged, { mode: 0o600, followSymlink: true });
  return { written: true, configPath };
}
