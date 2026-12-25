import { optionValue } from '../core/args.js';
import { DEFAULT_SERVICE_URL } from '../core/constants.js';

const BASE_URL_ENV_VARS = ['XMEMO_BASE_URL', 'XMEMO_URL', 'MEMORY_OS_BASE_URL', 'MEMORY_OS_URL'];

// An exported-but-empty variable (`XMEMO_BASE_URL=`) means "unset", matching
// the MCP stdio server; it must not shadow the next variable or the default.
export function environmentBaseUrl(env) {
  for (const name of BASE_URL_ENV_VARS) {
    const value = env?.[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

export function baseUrlOption(args, env) {
  return optionValue(args, '--base-url')
    ?? optionValue(args, '--url')
    ?? environmentBaseUrl(env)
    ?? DEFAULT_SERVICE_URL;
}
