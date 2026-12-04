#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAY_MS = 24 * 60 * 60 * 1000;

export function parseStrictCalendarDateUtc(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) {
    return null;
  }
  const parsed = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== dateStr) {
    return null;
  }
  return parsed;
}

export function checkCapabilitiesFreshness(content, { now = Date.now(), maxAgeDays = 120 } = {}) {
  const lines = String(content).split(/\r?\n/);
  const tableRows = lines.filter(
    (l) => l.startsWith('|') && !l.includes('---') && !l.includes('Capability | Status')
  );
  if (tableRows.length < 10) {
    throw new Error('docs/product/capabilities.md must contain at least 10 capability table rows.');
  }

  const dateRegex = /As of (\d{4}-\d{2}-\d{2}), source: docs\.xmemo\.dev/;
  const maxAgeMs = maxAgeDays * DAY_MS;

  for (const row of tableRows) {
    const match = row.match(dateRegex);
    if (!match) {
      throw new Error(
        `Every row in capabilities.md must carry an "As of <YYYY-MM-DD>, source: docs.xmemo.dev" verification mark. Offending row: ${row}`
      );
    }

    const dateStr = match[1];
    const rowDate = parseStrictCalendarDateUtc(dateStr);
    if (!rowDate) {
      throw new Error(`Invalid calendar date "${dateStr}" in capabilities.md row: ${row}`);
    }

    if (rowDate.getTime() > now + DAY_MS) {
      throw new Error(`Date "${dateStr}" in capabilities.md cannot be in the future.`);
    }

    const ageMs = now - rowDate.getTime();
    if (ageMs > maxAgeMs) {
      const ageDays = Math.floor(ageMs / DAY_MS);
      throw new Error(
        `Date "${dateStr}" in docs/product/capabilities.md is older than ${maxAgeDays} days (${ageDays} days). Re-verify capabilities against https://docs.xmemo.dev and update verification dates.`
      );
    }

    if (!/https:\/\/docs\.xmemo\.dev\/?/.test(row)) {
      throw new Error(`Row must contain a link to https://docs.xmemo.dev: ${row}`);
    }
  }

  return { rowCount: tableRows.length, maxAgeDays };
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
    const capPath = path.join(DEFAULT_REPO_ROOT, 'docs', 'product', 'capabilities.md');
    const content = await fs.readFile(capPath, 'utf8');
    const result = checkCapabilitiesFreshness(content);
    console.log(
      `Verified docs/product/capabilities.md freshness (${result.rowCount} rows within ${result.maxAgeDays} days).`
    );
  } catch (err) {
    console.error(err.message || String(err));
    process.exit(1);
  }
}
