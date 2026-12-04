import path from 'node:path';

import { fileExists, normalizeComparePath, userHome } from '../../core/runtime.js';
import { defaultCopilotConfigPath } from '../identity/paths.js';

export async function detectClient(clientId, env, mcpClients) {
  let filePaths = [];
  if (clientId === 'copilot-cli' || clientId === 'copilot') {
    filePaths.push(defaultCopilotConfigPath(env));
  } else {
    const client = mcpClients.get(clientId);
    if (client) {
      filePaths.push(client.defaultConfigPath(env));
    }
  }

  const home = userHome(env);
  if (clientId === 'cline') {
    if (process.platform === 'win32' && env.APPDATA) {
      filePaths.push(path.join(env.APPDATA, 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'));
    } else {
      if (process.platform === 'darwin') {
        filePaths.push(path.join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'));
      }
      filePaths.push(path.join(home, '.config', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'));
    }
  }

  const normHome = normalizeComparePath(home);
  for (const filePath of filePaths) {
    if (await fileExists(filePath)) {
      return { detected: true, path: filePath };
    }
    const parentDir = path.dirname(filePath);
    if (normalizeComparePath(parentDir) !== normHome && (await fileExists(parentDir))) {
      return { detected: true, path: filePath };
    }
  }

  return { detected: false };
}

