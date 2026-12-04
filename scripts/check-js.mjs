import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncSkillSharedModules } from './sync-skill-shared.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');

export const CHECK_ROOTS = [
  'bin',
  'src',
  'scripts',
  'skills/xmemo/scripts',
  'packages/skill-installer',
  'test'
];

const SYNTAX_CONCURRENCY = 8;

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'instanceof',
  'new',
  'await',
  'yield',
  'else',
  'do'
]);

const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with', 'catch']);

function canStartRegex(prevToken, prevPrevToken) {
  if (!prevToken) return true;
  if (prevToken.type === 'ident') {
    if (prevPrevToken?.type === 'punct' && (prevPrevToken.value === '.' || prevPrevToken.value === '?.')) {
      return false;
    }
    return REGEX_PREFIX_KEYWORDS.has(prevToken.value);
  }
  if (prevToken.type === 'punct') {
    if (prevToken.value === ')') {
      return Boolean(prevToken.closesControlParen);
    }
    return prevToken.value !== ']' && prevToken.value !== '++' && prevToken.value !== '--';
  }
  return false;
}

export function tokenizeJs(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  const templateBraceStack = [];
  const controlParenStack = [];

  if (source.startsWith('#!')) {
    while (i < len && source[i] !== '\n') i++;
  }

  while (i < len) {
    const ch = source[i];

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v') {
      i++;
      continue;
    }
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }

    // Single-line comment
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i++;
      continue;
    }

    // Multi-line comment
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }

    // Quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const startLine = line;
      i++;
      let val = '';
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\') {
          const next = source[i + 1] ?? '';
          if (next === '\n') line++;
          val += next;
          i += 2;
          continue;
        }
        if (source[i] === '\n') line++;
        val += source[i++];
      }
      i++;
      tokens.push({ type: 'string', value: val, line: startLine, braceDepth, parenDepth, bracketDepth });
      continue;
    }

    // Template literal start or continuation after ${ ... }
    if (
      ch === '`' ||
      (ch === '}' && templateBraceStack.length > 0 && braceDepth === templateBraceStack[templateBraceStack.length - 1])
    ) {
      if (ch === '}') {
        templateBraceStack.pop();
      }
      const startLine = line;
      i++;
      let closed = true;
      while (i < len) {
        if (source[i] === '\\') {
          if (source[i + 1] === '\n') line++;
          i += 2;
          continue;
        }
        if (source[i] === '$' && source[i + 1] === '{') {
          templateBraceStack.push(braceDepth);
          i += 2;
          closed = false;
          break;
        }
        if (source[i] === '`') {
          i++;
          closed = true;
          break;
        }
        if (source[i] === '\n') line++;
        i++;
      }
      if (closed) {
        tokens.push({ type: 'template', value: '', line: startLine, braceDepth, parenDepth, bracketDepth });
      } else {
        tokens.push({ type: 'punct', value: '${', line: startLine, braceDepth, parenDepth, bracketDepth });
      }
      continue;
    }

    // RegExp literal
    if (ch === '/' && canStartRegex(tokens[tokens.length - 1], tokens[tokens.length - 2])) {
      const startLine = line;
      let j = i + 1;
      let inClass = false;
      let validRegex = false;
      while (j < len) {
        const c = source[j];
        if (c === '\n' || c === '\r') break;
        if (c === '\\') {
          if (source[j + 1] === '\n' || source[j + 1] === '\r') break;
          j += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          j++;
          while (j < len && /[a-z]/i.test(source[j])) j++;
          validRegex = true;
          break;
        }
        j++;
      }
      if (validRegex) {
        i = j;
        tokens.push({ type: 'regex', value: '', line: startLine, braceDepth, parenDepth, bracketDepth });
        continue;
      }
    }

    // Identifier or keyword
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i++;
      while (i < len && /[A-Za-z0-9_$]/.test(source[i])) i++;
      tokens.push({
        type: 'ident',
        value: source.slice(start, i),
        line,
        braceDepth,
        parenDepth,
        bracketDepth
      });
      continue;
    }

    // Numeric literal
    if (/[0-9]/.test(ch)) {
      const start = i;
      i++;
      while (i < len && /[0-9A-Za-z_.]/.test(source[i])) i++;
      tokens.push({
        type: 'number',
        value: source.slice(start, i),
        line,
        braceDepth,
        parenDepth,
        bracketDepth
      });
      continue;
    }

    if ((ch === '+' && source[i + 1] === '+') || (ch === '-' && source[i + 1] === '-') || (ch === '?' && source[i + 1] === '.' && !/[0-9]/.test(source[i + 2] ?? ''))) {
      tokens.push({ type: 'punct', value: source.slice(i, i + 2), line, braceDepth, parenDepth, bracketDepth });
      i += 2;
      continue;
    }

    if (ch === '.' && source[i + 1] === '.' && source[i + 2] === '.') {
      tokens.push({ type: 'punct', value: '...', line, braceDepth, parenDepth, bracketDepth });
      i += 3;
      continue;
    }

    if (ch === '{') {
      tokens.push({ type: 'punct', value: '{', line, braceDepth, parenDepth, bracketDepth });
      braceDepth++;
      i++;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      tokens.push({ type: 'punct', value: '}', line, braceDepth, parenDepth, bracketDepth });
      i++;
      continue;
    }
    if (ch === '(') {
      const prev = tokens[tokens.length - 1];
      const isControl = Boolean(prev && prev.type === 'ident' && CONTROL_PAREN_KEYWORDS.has(prev.value));
      controlParenStack.push(isControl);
      tokens.push({ type: 'punct', value: '(', line, braceDepth, parenDepth, bracketDepth });
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      const closesControlParen = Boolean(controlParenStack.pop());
      tokens.push({ type: 'punct', value: ')', line, braceDepth, parenDepth, bracketDepth, closesControlParen });
      i++;
      continue;
    }
    if (ch === '[') {
      tokens.push({ type: 'punct', value: '[', line, braceDepth, parenDepth, bracketDepth });
      bracketDepth++;
      i++;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      tokens.push({ type: 'punct', value: ']', line, braceDepth, parenDepth, bracketDepth });
      i++;
      continue;
    }

    tokens.push({ type: 'punct', value: ch, line, braceDepth, parenDepth, bracketDepth });
    i++;
  }

  return tokens;
}

function parseBracedSpecifiers(tokens, startIdx) {
  const items = [];
  let i = startIdx + 1;
  while (i < tokens.length && !(tokens[i].type === 'punct' && tokens[i].value === '}')) {
    if (tokens[i].type === 'punct' && tokens[i].value === ',') {
      i++;
      continue;
    }
    const first = tokens[i];
    if (first.type === 'ident' || first.type === 'string') {
      const imported = first.value;
      let local = first.value;
      i++;
      if (i < tokens.length && tokens[i].type === 'ident' && tokens[i].value === 'as') {
        i++;
        if (i < tokens.length && (tokens[i].type === 'ident' || tokens[i].type === 'string')) {
          local = tokens[i].value;
          i++;
        }
      }
      items.push({ imported, local, line: first.line });
    } else {
      i++;
    }
  }
  return { items, nextIdx: i + 1 };
}

function collectBindingNames(tokens, startIdx) {
  const names = [];
  let i = startIdx;
  const baseBrace = tokens[startIdx]?.braceDepth ?? 0;
  const baseParen = tokens[startIdx]?.parenDepth ?? 0;
  const baseBracket = tokens[startIdx]?.bracketDepth ?? 0;

  function parsePattern(idx) {
    if (idx >= tokens.length) return idx;
    const tok = tokens[idx];
    if (tok.type === 'ident') {
      names.push(tok.value);
      return idx + 1;
    }
    if (tok.type === 'punct' && tok.value === '{') {
      const targetBrace = tok.braceDepth;
      let k = idx + 1;
      while (k < tokens.length && !(tokens[k].type === 'punct' && tokens[k].value === '}' && tokens[k].braceDepth === targetBrace)) {
        if (tokens[k].type === 'punct' && tokens[k].value === ',') {
          k++;
          continue;
        }
        if (tokens[k].type === 'punct' && tokens[k].value === '...') {
          k = parsePattern(k + 1);
          continue;
        }
        const keyTok = tokens[k];
        if (tokens[k + 1]?.type === 'punct' && tokens[k + 1].value === ':') {
          k = parsePattern(k + 2);
        } else if (keyTok.type === 'ident') {
          names.push(keyTok.value);
          k++;
        } else {
          k++;
        }
        if (tokens[k]?.type === 'punct' && tokens[k].value === '=') {
          k++;
          while (k < tokens.length) {
            const t = tokens[k];
            if (t.braceDepth === targetBrace && t.type === 'punct' && t.value === '}') break;
            if (t.braceDepth === targetBrace + 1 && t.parenDepth === baseParen && t.bracketDepth === baseBracket && t.type === 'punct' && t.value === ',') break;
            k++;
          }
        }
      }
      return k + 1;
    }
    if (tok.type === 'punct' && tok.value === '[') {
      const targetBracket = tok.bracketDepth;
      let k = idx + 1;
      while (k < tokens.length && !(tokens[k].type === 'punct' && tokens[k].value === ']' && tokens[k].bracketDepth === targetBracket)) {
        if (tokens[k].type === 'punct' && tokens[k].value === ',') {
          k++;
          continue;
        }
        if (tokens[k].type === 'punct' && tokens[k].value === '...') {
          k = parsePattern(k + 1);
          continue;
        }
        k = parsePattern(k);
        if (tokens[k]?.type === 'punct' && tokens[k].value === '=') {
          k++;
          while (k < tokens.length) {
            const t = tokens[k];
            if (t.bracketDepth === targetBracket && t.type === 'punct' && t.value === ']') break;
            if (t.bracketDepth === targetBracket + 1 && t.braceDepth === baseBrace && t.parenDepth === baseParen && t.type === 'punct' && t.value === ',') break;
            k++;
          }
        }
      }
      return k + 1;
    }
    return idx + 1;
  }

  while (i < tokens.length) {
    i = parsePattern(i);
    if (tokens[i]?.type === 'punct' && tokens[i].value === '=') {
      i++;
      while (i < tokens.length) {
        const t = tokens[i];
        if (t.braceDepth === baseBrace && t.parenDepth === baseParen && t.bracketDepth === baseBracket) {
          if (t.type === 'punct' && (t.value === ',' || t.value === ';')) break;
          if (t.type === 'ident' && (t.value === 'export' || t.value === 'import')) break;
        }
        i++;
      }
    }
    if (
      tokens[i]?.type === 'punct' &&
      tokens[i].value === ',' &&
      tokens[i].braceDepth === baseBrace &&
      tokens[i].parenDepth === baseParen &&
      tokens[i].bracketDepth === baseBracket
    ) {
      i++;
      continue;
    }
    break;
  }

  return { names, nextIdx: i };
}

export function parseEsmModule(source) {
  const tokens = tokenizeJs(source);
  const imports = [];
  const localExports = new Set();
  const reExports = [];

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.braceDepth !== 0 || tok.parenDepth !== 0 || tok.bracketDepth !== 0) {
      i++;
      continue;
    }

    if (tok.type === 'ident' && tok.value === 'import') {
      const next = tokens[i + 1];
      if (!next || (next.type === 'punct' && (next.value === '(' || next.value === '.'))) {
        i++;
        continue;
      }

      // Side-effect import: import './module.js'
      if (next.type === 'string') {
        imports.push({ specifier: next.value, bindings: [], line: tok.line });
        i += 2;
        continue;
      }

      const bindings = [];
      let j = i + 1;

      if (tokens[j]?.type === 'ident' && tokens[j].value !== 'from') {
        bindings.push({ imported: 'default', line: tokens[j].line });
        j++;
        if (tokens[j]?.type === 'punct' && tokens[j].value === ',') {
          j++;
        }
      }

      if (tokens[j]?.type === 'punct' && tokens[j].value === '*') {
        j++;
        if (tokens[j]?.type === 'ident' && tokens[j].value === 'as') {
          j += 2;
        }
      } else if (tokens[j]?.type === 'punct' && tokens[j].value === '{') {
        const parsed = parseBracedSpecifiers(tokens, j);
        for (const item of parsed.items) {
          bindings.push({ imported: item.imported, line: item.line });
        }
        j = parsed.nextIdx;
      }

      if (tokens[j]?.type === 'ident' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') {
        const afterFromIdx = j + 2;
        const hasJsonAttr = (tokens[afterFromIdx]?.type === 'ident' && (tokens[afterFromIdx].value === 'with' || tokens[afterFromIdx].value === 'assert'));
        imports.push({ specifier: tokens[j + 1].value, bindings, line: tok.line, hasJsonAttr });
        i = afterFromIdx;
        continue;
      }

      i = j;
      continue;
    }

    if (tok.type === 'ident' && tok.value === 'export') {
      const next = tokens[i + 1];
      if (!next) {
        i++;
        continue;
      }

      if (next.type === 'ident' && next.value === 'default') {
        localExports.add('default');
        i += 2;
        continue;
      }

      if (next.type === 'ident' && next.value === 'async' && tokens[i + 2]?.type === 'ident' && tokens[i + 2].value === 'function') {
        let j = i + 3;
        if (tokens[j]?.type === 'punct' && tokens[j].value === '*') j++;
        if (tokens[j]?.type === 'ident') localExports.add(tokens[j].value);
        i = j + 1;
        continue;
      }

      if (next.type === 'ident' && (next.value === 'function' || next.value === 'class')) {
        let j = i + 2;
        if (next.value === 'function' && tokens[j]?.type === 'punct' && tokens[j].value === '*') j++;
        if (tokens[j]?.type === 'ident') localExports.add(tokens[j].value);
        i = j + 1;
        continue;
      }

      if (next.type === 'ident' && (next.value === 'const' || next.value === 'let' || next.value === 'var')) {
        const { names, nextIdx } = collectBindingNames(tokens, i + 2);
        for (const name of names) localExports.add(name);
        i = nextIdx;
        continue;
      }

      if (next.type === 'punct' && next.value === '*') {
        let j = i + 2;
        let asName = null;
        if (tokens[j]?.type === 'ident' && tokens[j].value === 'as' && (tokens[j + 1]?.type === 'ident' || tokens[j + 1]?.type === 'string')) {
          asName = tokens[j + 1].value;
          j += 2;
        }
        if (tokens[j]?.type === 'ident' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') {
          const spec = tokens[j + 1].value;
          if (asName) {
            localExports.add(asName);
            reExports.push({ specifier: spec, bindings: [], star: false, line: tok.line });
          } else {
            reExports.push({ specifier: spec, bindings: [], star: true, line: tok.line });
          }
          i = j + 2;
          continue;
        }
      }

      if (next.type === 'punct' && next.value === '{') {
        const parsed = parseBracedSpecifiers(tokens, i + 1);
        const j = parsed.nextIdx;
        if (tokens[j]?.type === 'ident' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') {
          const spec = tokens[j + 1].value;
          reExports.push({
            specifier: spec,
            bindings: parsed.items.map((it) => ({ imported: it.imported, exported: it.local, line: it.line })),
            star: false,
            line: tok.line
          });
          for (const it of parsed.items) {
            localExports.add(it.local);
          }
          i = j + 2;
          continue;
        }
        for (const it of parsed.items) {
          localExports.add(it.local);
        }
        i = j;
        continue;
      }
    }

    i++;
  }

  return { imports, localExports, reExports };
}

function isRelativeSpecifier(specifier) {
  return (
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    specifier === '.' ||
    specifier === '..'
  );
}

export async function verifyEsmModuleGraph(files, { rootDir = REPO_ROOT } = {}) {
  const parsedCache = new Map();
  const exportsCache = new Map();
  const dirListingCache = new Map();
  const errors = [];

  async function existsExactCaseFile(targetPath) {
    const resolved = path.resolve(targetPath);
    const parentDir = path.dirname(resolved);
    const baseName = path.basename(resolved);

    let entries = dirListingCache.get(parentDir);
    if (!entries) {
      try {
        entries = new Set(await fs.readdir(parentDir));
      } catch {
        entries = new Set();
      }
      dirListingCache.set(parentDir, entries);
    }
    if (!entries.has(baseName)) return false;

    try {
      const st = await fs.stat(resolved);
      return st.isFile();
    } catch {
      return false;
    }
  }

  async function getModuleInfo(filePath) {
    const resolved = path.resolve(filePath);
    let info = parsedCache.get(resolved);
    if (!info) {
      const content = await fs.readFile(resolved, 'utf8');
      info = parseEsmModule(content);
      parsedCache.set(resolved, info);
    }
    return info;
  }

  async function resolveModuleExports(filePath, visited = new Set()) {
    const resolved = path.resolve(filePath);
    if (exportsCache.has(resolved) && visited.size === 0) {
      return exportsCache.get(resolved);
    }
    if (visited.has(resolved)) {
      return new Set();
    }
    const nextVisited = new Set(visited);
    nextVisited.add(resolved);

    const info = await getModuleInfo(resolved);
    const exported = new Set(info.localExports);

    for (const re of info.reExports) {
      if (!re.star || !isRelativeSpecifier(re.specifier)) continue;
      const cleanSpec = re.specifier.split(/[?#]/)[0];
      const targetPath = path.resolve(path.dirname(resolved), cleanSpec);
      if (/\.[m]?js$/.test(targetPath) && (await existsExactCaseFile(targetPath))) {
        const subExports = await resolveModuleExports(targetPath, nextVisited);
        for (const name of subExports) {
          if (name !== 'default') {
            exported.add(name);
          }
        }
      }
    }

    if (visited.size === 0) {
      exportsCache.set(resolved, exported);
    }
    return exported;
  }

  for (const rawFile of files) {
    const file = path.resolve(rawFile);
    if (file.endsWith('.cjs')) continue;

    const info = await getModuleInfo(file);
    const fileDir = path.dirname(file);
    const relSource = path.relative(rootDir, file).replace(/\\/g, '/');

    const checkSpecifier = async (specifier, bindings, line, hasJsonAttr = false) => {
      if (!isRelativeSpecifier(specifier)) return;

      const cleanSpec = specifier.split(/[?#]/)[0];
      const targetPath = path.resolve(fileDir, cleanSpec);
      const exists = await existsExactCaseFile(targetPath);

      if (!exists) {
        errors.push(`${relSource}:${line} -> Missing relative module '${specifier}'`);
        return;
      }

      if (/\.[m]?js$/.test(targetPath) && bindings.length > 0) {
        const targetExports = await resolveModuleExports(targetPath);
        for (const binding of bindings) {
          if (!targetExports.has(binding.imported)) {
            errors.push(
              `${relSource}:${binding.line} -> Export '${binding.imported}' is not exported by '${specifier}'`
            );
          }
        }
      } else if (targetPath.endsWith('.json')) {
        if (!hasJsonAttr) {
          errors.push(
            `${relSource}:${line} -> Static JSON import '${specifier}' requires \`with { type: 'json' }\` import attributes`
          );
        }
        for (const binding of bindings) {
          if (binding.imported !== 'default') {
            errors.push(
              `${relSource}:${binding.line} -> Named export '${binding.imported}' is not supported on JSON module '${specifier}'`
            );
          }
        }
      }
    };

    for (const imp of info.imports) {
      await checkSpecifier(imp.specifier, imp.bindings, imp.line, imp.hasJsonAttr);
    }
    for (const re of info.reExports) {
      await checkSpecifier(re.specifier, re.bindings, re.line, false);
    }
  }

  return errors;
}

export async function collectJavaScriptFiles(dir, output = []) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      return output;
    }
    throw error;
  }

  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectJavaScriptFiles(entryPath, output);
    } else if (entry.isFile() && /\.[cm]?js$/.test(entry.name)) {
      output.push(path.resolve(entryPath));
    }
  }

  return output;
}

export async function runSyntaxChecks(files, concurrency = SYNTAX_CONCURRENCY) {
  let cursor = 0;
  let failedCode = 0;

  async function worker() {
    while (cursor < files.length && failedCode === 0) {
      const file = files[cursor++];
      const code = await new Promise((resolve) => {
        const child = spawn(process.execPath, ['--check', file], {
          stdio: 'inherit',
          windowsHide: true
        });
        child.on('error', (err) => {
          console.error(`Failed to run syntax check on ${file}: ${err.message}`);
          resolve(1);
        });
        child.on('close', (exitCode) => {
          resolve(exitCode ?? 1);
        });
      });

      if (code !== 0 && failedCode === 0) {
        failedCode = code;
      }
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), Math.max(1, files.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return failedCode;
}

async function checkSkillSizeCaps(rootDir) {
  const MAX_SKILL_BYTES = 12 * 1024;
  const violations = [];
  for (const sub of ['scripts', 'references']) {
    const baseDir = path.join(rootDir, 'skills', 'xmemo', sub);
    const stack = [baseDir];
    while (stack.length > 0) {
      const dir = stack.pop();
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(fullPath);
        else if (entry.isFile() && (entry.name.endsWith('.mjs') || entry.name.endsWith('.md'))) {
          const raw = await fs.readFile(fullPath, 'utf8');
          const lfBytes = Buffer.byteLength(raw.replace(/\r\n/g, '\n'), 'utf8');
          if (lfBytes > MAX_SKILL_BYTES) {
            violations.push(`${path.relative(rootDir, fullPath).replace(/\\/g, '/')} (${lfBytes} > ${MAX_SKILL_BYTES} bytes)`);
          }
        }
      }
    }
  }
  return violations;
}

async function main() {
  const sharedSync = await syncSkillSharedModules({ check: true, rootDir: REPO_ROOT });
  if (!sharedSync.ok) {
    console.error(`Shared skill modules are out of sync with src/shared/: ${sharedSync.drifted.join(', ')}. Run \`node scripts/sync-skill-shared.mjs\`.`);
    process.exit(1);
  }

  const sizeViolations = await checkSkillSizeCaps(REPO_ROOT);
  if (sizeViolations.length > 0) {
    console.error(`Skill module/reference 12 KiB size-cap exceeded:\n  - ${sizeViolations.join('\n  - ')}`);
    process.exit(1);
  }

  const discovered = [];
  for (const root of CHECK_ROOTS) {
    await collectJavaScriptFiles(path.join(REPO_ROOT, root), discovered);
  }
  const files = [...new Set(discovered)].sort();

  const linkErrors = await verifyEsmModuleGraph(files, { rootDir: REPO_ROOT });
  if (linkErrors.length > 0) {
    console.error('Static ESM import/export check failed:');
    for (const err of linkErrors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const syntaxExitCode = await runSyntaxChecks(files, SYNTAX_CONCURRENCY);
  if (syntaxExitCode !== 0) {
    process.exit(syntaxExitCode);
  }

  for (const file of files) {
    const raw = await fs.readFile(file, 'utf8');
    if (raw.startsWith('#!') && /^#![^\n]*\r\n/.test(raw)) {
      const rel = path.relative(REPO_ROOT, file).replace(/\\/g, '/');
      console.error(`CRLF shebang detected in executable script (breaks POSIX /usr/bin/env): ${rel}`);
      process.exit(1);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === SCRIPT_PATH.toLowerCase()) {
  await main();
}
