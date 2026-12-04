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

**File:** `src/mcp/identity/paths.js`

Add and export a pure helper returning the client's default MCP configuration path:

```javascript
export function defaultFoobarConfigPath(env = process.env) {
  const home = userHome(env);
  return path.join(home, '.foobar', 'mcp.json');
}
```

Platform-specific example (Windows / macOS / Linux):

```javascript
export function defaultFoobarConfigPath(env = process.env) {
  if (process.platform === 'win32' && env.APPDATA) {
    return path.join(env.APPDATA, 'Foobar', 'mcp.json');
  }
  const home = userHome(env);
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Foobar', 'mcp.json');
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'foobar', 'mcp.json');
}
```

*(Optional)* Re-export the helper in `src/mcp/clients.js` if external callers or tests import path helpers from there.

### 2. Add the Declarative Entry to `CLIENT_REGISTRY`

**File:** `src/clients/registry.js`

Import your path helper and add a declarative entry to `CLIENT_REGISTRY` using `jsonMcpSpec(...)` (or `commandMcpSpec(...)`, `remoteMcpSpec(...)`, `nestedTransportMcpSpec(...)`):

```javascript
{
  id: 'foobar',
  label: 'FooBar IDE',
  aliases: ['foobar-ide'],
  detect: (env) => dirExists(path.dirname(defaultFoobarConfigPath(env))),
  mcp: jsonMcpSpec('foobar', 'FooBar IDE', defaultFoobarConfigPath, {
    urlKey: 'url',               // 'url' | 'httpUrl' | 'serverUrl'
    authentication: 'env-bearer' // 'env-bearer' | 'oauth'
  }),
  profile: null,
  skill: null,
  pluginId: null,
  doctor: null,
  setupRecipe: 'standard-mcp',
  uninstallRecipe: 'standard'
}
```

Because `src/mcp/formats/json.js` resolves JSON client specs dynamically from `CLIENT_REGISTRY`, **no duplicate array or per-client wrapper functions are needed**.

---

## Declarative MCP Spec Options

### HTTP Streamable MCP (`jsonMcpSpec`)

```javascript
mcp: jsonMcpSpec('foobar', 'FooBar IDE', defaultFoobarConfigPath, {
  urlKey: 'url',                 // 'url' | 'httpUrl' | 'serverUrl'
  authentication: 'env-bearer',  // 'env-bearer' | 'oauth'
  section: 'mcpServers',         // Custom top-level map key if not 'mcpServers'
  defaultIdentityId: 'foobar',   // Override X-Memory-OS-Agent-ID if shared across variants
  requiredTopLevel: { schema_version: 1 }, // Preserved if already set
  extra: { type: 'streamable-http' }       // Additional fields merged into server object
})
```

### Command-Based `mcp-remote` (`commandMcpSpec`)

For hosts that launch `npx -y mcp-remote`:

```javascript
mcp: commandMcpSpec('foobar', 'FooBar IDE', defaultFoobarConfigPath, {
  section: 'mcpServers' // or 'context_servers' (e.g. Zed)
})
```

### Nested Transport (`nestedTransportMcpSpec`)

For hosts using `experimentalModelContextProtocolServers` with nested `transport`:

```javascript
mcp: nestedTransportMcpSpec('foobar', 'FooBar IDE', defaultFoobarConfigPath)
```

### Runtime Registration (`registerClient`)

Tests and embedders can also register or remove clients dynamically at runtime without modifying static files:

```javascript
import { registerClient, unregisterClient } from './src/clients/registry.js';

registerClient({
  id: 'custom-agent',
  label: 'Custom Agent',
  aliases: [],
  mcp: {
    configKind: 'json',
    transport: 'http',
    urlKey: 'url',
    authentication: 'oauth',
    section: 'mcpServers',
    defaultConfigPath: (env) => '/path/to/custom-mcp.json'
  }
});
```

---

## Detection Safety Rules

When implementing `detect(env)` or adding paths scanned by `detectedSetupTargets`:
- Never use shared parent directories (such as `$HOME`, `~/.config`, `%APPDATA%`, or VS Code's `Code/User`) as sole installation proof for a distinct client—check a client-specific file or subdirectory instead.
- Respect environment overrides (`HOME`, `USERPROFILE`, `APPDATA`, `XDG_CONFIG_HOME`, `CODEX_HOME`).

---

## Verification Checklist

After adding a client:

```bash
# 1. Static syntax, import graph, and shared-module sync gate
npm run lint

# 2. Preview generated MCP config and setup plan without touching disk
node bin/xmemo.js mcp config --client foobar
node bin/xmemo.js setup foobar --dry-run

# 3. Run the command-model & full test suite
npm test
```
