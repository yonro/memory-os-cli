# Adding New AI Client Support

This guide explains how to add support for a new AI client (IDE, editor, or CLI agent) to `@xmemo/client`.

## Architecture Overview

All client definitions live in **one declarative registry**: [`src/clients/registry.js`](src/clients/registry.js).

Every command (`setup`, `uninstall`, `status`, `mcp`, `profile`, `skill`, `plugin`, `doctor`, `init`) reads capabilities dynamically from `CLIENT_REGISTRY`—command handlers contain zero hardcoded client IDs.

The codebase supports three MCP configuration formats:
- **JSON / JSONC** (`src/mcp/formats/json.js`) — Most modern AI clients (supports `//` and `/* */` comments and trailing commas on read, plus atomic symlink-preserving writes)
- **TOML** (`src/mcp/formats/toml.js`) — Codex, Grok
- **YAML** (`src/mcp/formats/yaml.js`) — Hermes

---

## Steps to Add a New JSON Client

### 1. Add the Config Path Helper

**File:** `src/mcp/identity/paths.js` (and re-export in `src/config/paths.js`)

Add and export a helper returning the client's default MCP configuration path:

```javascript
export function defaultFoobarConfigPath(env = process.env) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  return path.join(home, '.foobar', 'mcp.json');
}
```

Platform-specific example (Windows / macOS / Linux):

```javascript
export function defaultFoobarConfigPath(env = process.env) {
  if (process.platform === 'win32' && env.APPDATA) {
    return path.join(env.APPDATA, 'Foobar', 'mcp.json');
  }
  const home = env.USERPROFILE || env.HOME || os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Foobar', 'mcp.json');
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'foobar', 'mcp.json');
}
```

### 2. Add the Declarative Entry to `CLIENT_REGISTRY`

**File:** `src/clients/registry.js`

Import your path helper and add an entry to `CLIENT_REGISTRY`:

```javascript
{
  id: 'foobar',
  label: 'FooBar IDE',
  aliases: ['foobar-ide'],
  setupAlias: 'foobar',
  mcp: {
    configKind: 'json',
    defaultConfigPath: defaultFoobarConfigPath,
    configPathCandidates: (env) => [defaultFoobarConfigPath(env)],
    buildSnippet: (mcpUrl, identity, options = {}) =>
      jsonClientSnippet('foobar', mcpUrl, identity, options),
    writeConfig: (configPath, mcpUrl, identity, options = {}) =>
      mergeJsonClientMcpConfig('foobar', configPath, mcpUrl, identity, options.force, options),
    removeConfig: (configPath, options = {}) =>
      removeJsonClientMcpConfig('foobar', configPath, options),
    section: 'mcpServers',
    serverKind: 'http',           // 'http' | 'mcp-remote' | 'nested-transport'
    urlKey: 'url',                // 'url' | 'httpUrl' | 'serverUrl'
    authentication: 'env-bearer', // 'env-bearer' | 'oauth'
    bearerSyntax: 'env-colon'     // 'env-colon' (${env:XMEMO_KEY}) | 'plain' (${XMEMO_KEY})
  },
  profile: null,
  skillDir: null,
  pluginId: null,
  doctor: null,
  detect: async (env, options = {}) => detectClientByCandidates('foobar', env, options)
}
```

Because `src/mcp/formats/json.js` resolves JSON client specs dynamically from `CLIENT_REGISTRY`, **no duplicate array or per-client wrapper functions are needed**.

### Runtime Registration (`registerClient`)

Tests and embedders can also register or remove clients dynamically at runtime:

```javascript
import { registerClient, unregisterClient } from './src/clients/registry.js';

registerClient({
  id: 'custom-agent',
  label: 'Custom Agent',
  aliases: [],
  setupAlias: 'custom-agent',
  mcp: {
    configKind: 'json',
    defaultConfigPath: () => '/path/to/custom-mcp.json',
    configPathCandidates: () => ['/path/to/custom-mcp.json'],
    buildSnippet: (mcpUrl, identity, options = {}) =>
      jsonClientSnippet('custom-agent', mcpUrl, identity, options),
    writeConfig: (configPath, mcpUrl, identity, options = {}) =>
      mergeJsonClientMcpConfig('custom-agent', configPath, mcpUrl, identity, options.force, options),
    removeConfig: (configPath, options = {}) =>
      removeJsonClientMcpConfig('custom-agent', configPath, options),
    section: 'mcpServers',
    serverKind: 'http',
    urlKey: 'url',
    authentication: 'oauth'
  },
  detect: async () => ({ detected: false })
});
```

---

## Detection Safety Rules

When implementing `detect(env, options)` or `configPathCandidates(env)`:
- Return `{ detected: boolean, reason?: string }` (or delegate to `detectClientByCandidates`).
- Never use shared parent directories (such as `$HOME`, `~/.config`, `%APPDATA%`, or VS Code's `Code/User`) as sole installation proof for a distinct client—check a client-specific file or subdirectory instead (`isGenericSharedParentDir` rejects generic roots).
- Respect environment overrides (`HOME`, `USERPROFILE`, `APPDATA`, `XDG_CONFIG_HOME`, `CODEX_HOME`, `COPILOT_HOME`, `HERMES_HOME`).

---

## Verification Checklist

After adding a client:

```bash
# 1. Static syntax, import graph, size-cap, and shared-module sync gate
npm run lint

# 2. Preview generated MCP config and setup plan without touching disk
node bin/memory-os.js mcp config --client foobar
node bin/memory-os.js setup foobar --dry-run

# 3. Run the command-model & full test suite
npm test
```
