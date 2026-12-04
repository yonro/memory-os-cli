#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_SKILL_FILE_BYTES = 12_288;

export const SHARED_SKILL_MODULES = Object.freeze([
  {
    sourceRel: 'src/shared/refusal-codes.js',
    targetRel: 'skills/xmemo/scripts/lib/refusal-codes.mjs',
  },
  {
    sourceRel: 'src/shared/time-filters.js',
    targetRel: 'skills/xmemo/scripts/lib/time-filters.mjs',
  },
  {
    sourceRel: 'src/shared/origin-guard.js',
    targetRel: 'skills/xmemo/scripts/lib/origin-guard.mjs',
  },
]);

export function renderSkillSharedModule(sourceRel, sourceContent) {
  const normalizedBody = sourceContent.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '').trimEnd();
  const header = `// Generated from ${sourceRel} by scripts/sync-skill-shared.mjs — do not edit directly.\n`;
  const rendered = `${header}\n${normalizedBody}\n`;
  const bytes = Buffer.byteLength(rendered, 'utf8');
  if (bytes > MAX_SKILL_FILE_BYTES) {
    throw new Error(`Generated skill module for ${sourceRel} exceeds ${MAX_SKILL_FILE_BYTES} LF-bytes (${bytes} bytes).`);
  }
  if (rendered.includes('\r')) {
    throw new Error(`Generated skill module for ${sourceRel} contains CR characters.`);
  }
  if (/\/v1\//.test(rendered)) {
    throw new Error(`Generated skill module for ${sourceRel} must not contain /v1/ route literals.`);
  }
  return rendered;
}

export async function syncSkillSharedModules({ check = false, rootDir = repoRoot } = {}) {
  const drifted = [];
  for (const { sourceRel, targetRel } of SHARED_SKILL_MODULES) {
    const sourcePath = path.join(rootDir, sourceRel);
    const targetPath = path.join(rootDir, targetRel);
    const sourceRaw = await fs.readFile(sourcePath, 'utf8');
    const expected = renderSkillSharedModule(sourceRel, sourceRaw);

    let actual = null;
    try {
      const targetBuf = await fs.readFile(targetPath);
      actual = targetBuf.toString('utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }

    if (actual !== expected) {
      if (check) {
        drifted.push(targetRel);
      } else {
        await fs.mkdir(path.dirname(targetPath), { recursive: true });
        await fs.writeFile(targetPath, Buffer.from(expected, 'utf8'));
      }
    }
  }
  return { ok: drifted.length === 0, drifted };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const check = process.argv.includes('--check');
  const result = await syncSkillSharedModules({ check });
  if (!result.ok) {
    console.error(`Shared skill modules are out of sync with src/shared/:\n  - ${result.drifted.join('\n  - ')}\nRun \`node scripts/sync-skill-shared.mjs\` to update.`);
    process.exit(1);
  }
  if (!check) {
    console.log(`Synced ${SHARED_SKILL_MODULES.length} shared modules into skills/xmemo/scripts/lib/.`);
  }
}
