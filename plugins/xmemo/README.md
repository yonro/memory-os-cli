# XMemo Agent Plugin

`plugins/xmemo` is a portable Agent Plugins 1.0 package for GitHub Copilot. It combines a bundled memory skill with XMemo's OAuth-native remote Streamable HTTP MCP server.

## Marketplace metadata

| Field | Value |
| --- | --- |
| Plugin name | `xmemo` |
| Version | `0.4.193` |
| Short description | Persistent, user-owned memory for AI agents: recall project context, remember durable knowledge, and resume work across sessions through XMemo MCP. |
| Author | yonro |
| Author URL | `https://github.com/yonro` |
| Repository | `https://github.com/yonro/memory-os-cli` |
| Plugin path | `plugins/xmemo` |
| Homepage | `https://xmemo.dev/product/mcp` |
| License | MIT |
| Keywords | `xmemo`, `persistent-memory`, `agent-memory`, `memory-os`, `mcp`, `ai-agents`, `copilot`, `productivity`, `privacy` |

The manifest version follows the `@xmemo/client` CLI version, not the separately versioned hosted MCP Registry service.

## Authentication

The primary runtime is `streamable-http` at `https://xmemo.dev/mcp`. Copilot discovers the endpoint's OAuth protected-resource metadata, then opens an interactive browser authorization flow. No Authorization header, API key, environment value, or token is stored in `mcp.json`.

After installation, sign in from **Customize > Installed > XMemo > Sign in** when prompted. Browser OAuth is the out-of-box flow for the Copilot App, Copilot CLI, and VS Code; it requires no local Node.js or `npx` dependency.

For local CLI, unattended, or headless integrations that cannot complete interactive OAuth, `xmemo-mcp` is an optional alternative. It reads a user-provided `XMEMO_KEY` from the launching environment or an approved credential created by `xmemo login`. The stdio path remains credential-free for capability discovery but requires authentication for real tool execution.

## Components

- `plugin.json`: closed Agent Plugins 1.0 manifest and marketplace metadata.
- `mcp.json`: OAuth-native remote `xmemo` Streamable HTTP configuration.
- `skills/xmemo/SKILL.md`: guidance for recall, durable writes, continuity, and browser sign-in.

## Local review

Validate the package without touching the user's normal Copilot configuration:

```bash
node scripts/check-agent-plugin.mjs
COPILOT_HOME="$(mktemp -d)" copilot plugin install ./plugins/xmemo
```

## Awesome Copilot submission fields

Copy these values into the `github/awesome-copilot` External Plugin form after the reviewed change has an immutable ref and/or commit SHA:

| Form field | Submission value |
| --- | --- |
| `plugin-name` | `xmemo` |
| `short-description` | Persistent, user-owned memory for AI agents: recall project context, remember durable knowledge, and resume work across sessions through XMemo MCP. |
| `github-repository` | `yonro/memory-os-cli` |
| `plugin-path` | `plugins/xmemo` |
| `immutable-ref` | `<immutable-ref>` |
| `immutable-sha` | `<40-char-commit-sha>` |
| `version` | `0.4.193` |
| `license` | `MIT` |
| `author-name` | `yonro` |
| `author-url` | `https://github.com/yonro` |
| `homepage-url` | `https://xmemo.dev/product/mcp` |
| `keywords` | `xmemo`, `persistent-memory`, `agent-memory`, `memory-os`, `mcp`, `ai-agents`, `copilot`, `productivity`, `privacy` |

Do not submit a branch as `immutable-ref`. If both a ref and SHA are provided, they must resolve to the same commit.
