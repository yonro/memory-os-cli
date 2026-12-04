#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_NODE_ENGINE = '>=22.22.0';

const ALLOWED_ROOT_FILES = new Set([
  'package.json',
  'README.md',
  'README_CN.md',
  'LICENSE',
]);

const ALLOWED_PREFIXES = [
  'bin/',
  'src/',
  'docs/assets/',
];

const REQUIRED_PACKED_FILES = [
  'package.json',
  'README.md',
  'LICENSE',
  'bin/memory-os.js',
  'bin/mcp-stdio.js',
  'src/cli.js',
];

export function isAllowedCliPackPath(filePath) {
  const normalized = String(filePath).replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || normalized.includes('..')) {
    return false;
  }
  if (ALLOWED_ROOT_FILES.has(normalized)) {
    return true;
  }
  return ALLOWED_PREFIXES.some((prefix) => normalized.startsWith(prefix) && normalized.length > prefix.length);
}

export function isSensitiveCliPackSegment(segment) {
  const lower = String(segment).toLowerCase();
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (/(secret|token|key|credential)/i.test(lower)) return true;
  if (lower === '.xmemo.bak' || lower.endsWith('.xmemo.bak')) return true;
  if (lower.endsWith('.tgz')) return true;
  return false;
}

export function validateCliPackManifest(packageJson, packedPaths) {
  if (packageJson?.engines?.node !== EXPECTED_NODE_ENGINE) {
    throw new Error(
      `CLI pack verification failed: expected package.json engines.node === "${EXPECTED_NODE_ENGINE}", got ${JSON.stringify(packageJson?.engines?.node)}`
    );
  }

  if (!Array.isArray(packedPaths) || packedPaths.length === 0) {
    throw new Error('CLI pack verification failed: npm pack returned an empty file list.');
  }

  const normalizedPaths = packedPaths.map((p) => String(p).replace(/\\/g, '/'));
  const disallowedPaths = [];
  const sensitivePaths = [];

  for (const relPath of normalizedPaths) {
    if (!isAllowedCliPackPath(relPath)) {
      disallowedPaths.push(relPath);
    }

    const segments = relPath.split('/');
    if (segments.some((seg) => isSensitiveCliPackSegment(seg))) {
      sensitivePaths.push(relPath);
    }
  }

  if (disallowedPaths.length > 0) {
    throw new Error(
      `CLI pack verification failed: disallowed file(s) outside package whitelist: ${disallowedPaths.join(', ')}`
    );
  }

  if (sensitivePaths.length > 0) {
    throw new Error(
      `CLI pack verification failed: sensitive-matching file(s) found in tarball: ${sensitivePaths.join(', ')}`
    );
  }

  const pathSet = new Set(normalizedPaths);
  for (const requiredFile of REQUIRED_PACKED_FILES) {
    if (!pathSet.has(requiredFile)) {
      throw new Error(`CLI pack verification failed: required file missing from tarball: ${requiredFile}`);
    }
  }

  return {
    fileCount: normalizedPaths.length,
    files: normalizedPaths,
  };
}

function findNpmCli() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (candidate.endsWith('.js') && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function runNpmPackDryRunJson(cwd) {
  const npmCli = findNpmCli();
  const packArgs = ['pack', '--dry-run', '--json', '--ignore-scripts'];

  let result;
  if (npmCli) {
    result = spawnSync(process.execPath, [npmCli, ...packArgs], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
  } else if (process.platform === 'win32') {
    result = spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...packArgs], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
  } else {
    result = spawnSync('npm', packArgs, {
      cwd,
      encoding: 'utf8',
    });
  }

  if (result.error) {
    throw new Error(`Failed to execute npm pack --dry-run --json: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `npm pack --dry-run --json exited with code ${result.status}: ${(result.stderr || result.stdout || '').trim()}`
    );
  }

  const rawStdout = (result.stdout || '').trim();
  const jsonStart = rawStdout.indexOf('[');
  if (jsonStart === -1) {
    throw new Error(`Unexpected npm pack JSON output: ${rawStdout}`);
  }

  const parsed = JSON.parse(rawStdout.slice(jsonStart));
  if (!Array.isArray(parsed) || !parsed[0] || !Array.isArray(parsed[0].files)) {
    throw new Error('Unexpected npm pack JSON schema: missing [0].files array.');
  }
  return parsed[0];
}

export async function verifyCliPack({ repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const pkgPath = path.join(repoRoot, 'package.json');
  const packageJson = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
  const packReport = runNpmPackDryRunJson(repoRoot);
  const packedPaths = packReport.files.map((entry) => entry.path);
  const validated = validateCliPackManifest(packageJson, packedPaths);

  return {
    name: packReport.name || packageJson.name,
    version: packReport.version || packageJson.version,
    enginesNode: packageJson.engines.node,
    fileCount: validated.fileCount,
    files: validated.files,
  };
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  const currentPath = fileURLToPath(import.meta.url);
  if (process.argv[1] === currentPath || path.resolve(process.argv[1]) === currentPath) {
    return true;
  }
  try {
    return realpathSync(process.argv[1]) === realpathSync(currentPath);
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  try {
    const report = await verifyCliPack();
    console.log(
      `Verified ${report.name}@${report.version} npm pack whitelist (${report.fileCount} files, engines.node ${report.enginesNode}).`
    );
  } catch (err) {
    console.error(err.message || String(err));
    process.exit(1);
  }
}
