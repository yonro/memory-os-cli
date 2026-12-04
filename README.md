# XMemo: Memory OS for AI Agents

[![XMemo logo](./docs/assets/logo.png)](https://xmemo.dev)

[![CI](https://github.com/yonro/memory-os-cli/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yonro/memory-os-cli/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@xmemo/client?style=flat-square&logo=npm&logoColor=white&label=npm)](https://www.npmjs.com/package/@xmemo/client)
[![Skill version](https://img.shields.io/github/v/release/yonro/memory-os-cli?filter=skill-v*&label=skill&style=flat-square)](https://clawhub.ai/skill/xmemo)
[![Node.js version](https://img.shields.io/node/v/@xmemo/client?style=flat-square&logo=nodedotjs&logoColor=white&label=node)](https://www.npmjs.com/package/@xmemo/client)
[![MIT license](https://img.shields.io/npm/l/@xmemo/client?style=flat-square&label=license)](./LICENSE)
[![MCP compatible](https://img.shields.io/badge/MCP-compatible-2563eb?style=flat-square)](https://modelcontextprotocol.io/)
[![MCP Badge](https://lobehub.com/badge/mcp/yonro-memory-os-cli?style=flat)](https://lobehub.com/mcp/yonro-memory-os-cli)
[![Glama quality score](https://glama.ai/mcp/servers/yonro/memory-os-cli/badges/score.svg)](https://glama.ai/mcp/servers/yonro/memory-os-cli)

XMemo is a user-owned Memory OS for AI agents: persistent memory, project context and session continuity with agent identity, provenance and governed access, shared across AI clients through MCP, the CLI and a public REST API surface.

[English](README.md) · [简体中文](README_CN.md) | [Documentation](https://docs.xmemo.dev/) · [Hosted MCP](https://xmemo.dev/mcp)

[Quick start](#quick-start) · [Beyond MCP](#beyond-mcp) · [XMemo CLI](#xmemo-cli) · [Integrations](#supported-integrations) · [Connection modes](#connection-modes) · [Account & auth](#account-and-authentication) · [Command reference](#command-reference) · [Security](#security-by-default) · [Versioning & releases](#versioning-and-releases)

---

## Beyond MCP

MCP is one access surface of XMemo, not the product boundary. XMemo provides a persistent, governed memory operating layer across AI tools and agents:

- **[Persistent Memory](https://docs.xmemo.dev/docs/tools/remember)**: store, search, list, update, and soft-delete durable facts, preferences, and operational knowledge across sessions.
- **[Context Recall](https://docs.xmemo.dev/docs/tools/recall-context)**: retrieve focused, relevant context on demand with token-budget controls and document expansions.
- **[Session Continuity & Working State](https://docs.xmemo.dev/docs/guides/resume-and-handoff)**: restart snapshots and working-state save/restore so agents resume context cleanly across process restarts.
- **[Project Context & Decisions](https://docs.xmemo.dev/docs/concepts/projects)**: track project-scoped facts, [TODOs](https://docs.xmemo.dev/docs/tools/todos), and durable architectural decisions across agent workflows.
- **[Agent Identity & Provenance](https://docs.xmemo.dev/docs/concepts/provenance-attribution)**: track authorship and origin per memory record via [agent instance attribution](https://docs.xmemo.dev/docs/concepts/agent-identity) without conflating credentials.
- **[Governed Access](https://docs.xmemo.dev/docs/concepts/scopes)**: scoped tokens, native OAuth where supported, soft/hard deletion, and sensitive-memory governance ([governance details](https://docs.xmemo.dev/docs/concepts/governance-retention)).
- **Native Integrations & Skill**: dedicated integrations for [OpenClaw](https://docs.xmemo.dev/docs/connect/openclaw), [Hermes](https://docs.xmemo.dev/docs/connect/hermes), [XMemo Skill](https://docs.xmemo.dev/docs/skills/quickstart) ([ClawHub](https://clawhub.ai/skill/xmemo)), and [DeepSeek DSH](https://docs.xmemo.dev/docs/connect/deepseek-harness) (Preview).
- **Access Surfaces**: unified across [Model Context Protocol](https://docs.xmemo.dev/docs/mcp/overview), the local CLI (`xmemo`), and the public [REST API](https://docs.xmemo.dev/docs/api/authentication).

*Preview: [Cloud Skills](https://docs.xmemo.dev/docs/concepts/cloud-skills); [Dream](https://docs.xmemo.dev/docs/concepts/dream-reflection) (off by default); [Teams](https://docs.xmemo.dev/docs/capabilities/teams) (Business plan not yet available). [Knowledge Bases](https://docs.xmemo.dev/docs/concepts/knowledge-bases) are available where enabled for the account.*

## XMemo CLI

[`@xmemo/client`](https://www.npmjs.com/package/@xmemo/client) is the official zero-dependency control plane for connecting AI tools to [XMemo](https://xmemo.dev) and interacting with the public REST API. This repository ships:

- **`@xmemo/client` CLI & `xmemo-mcp` stdio server**: setup, diagnostics, behavior profiles, MCP transport, and direct service commands (`memory`, `project`, `context`, `state`, `restart`, `knowledge`, `dream`, `cloud-skill`, `account`).
- **XMemo Skill & curated plugin index**: standalone agent skill (`skills/xmemo`, published as `@xmemo/skill`) and pinned host plugin registry (`src/plugins/index.json`).
- **Registry metadata**: canonical descriptors for MCP Registry (`server.json`), LobeHub (`lhm.plugin.json`), and Context7 (`context7.json`). The GitHub Copilot App plugin is maintained separately in [yonro/xmemo-copilot](https://github.com/yonro/xmemo-copilot); the hosted XMemo service implementation is private.

![XMemo CLI architecture](./docs/assets/xmemo-cli-architecture.svg)

| Property | Value |
| --- | --- |
| **Package** | [`@xmemo/client`](https://www.npmjs.com/package/@xmemo/client) |
| **Primary command** | `xmemo` (aliases: `client`, `memory-os`) |
| **Local MCP command** | `xmemo-mcp` (equivalent to `xmemo mcp serve`) |
| **Hosted MCP** | `https://xmemo.dev/mcp` |
| **Runtime** | Node.js 22.22.0 or later |
| **License** | MIT |

## Quick start

### 1. Guided onboarding (`xmemo init`)

```bash
npm install -g @xmemo/client
xmemo init
```

`xmemo init` (alias: `xmemo start`) walks through account authentication, installed client detection, MCP configuration, behavior profiles, skills, and host plugins in one plan. Useful flags: `--dry-run` (zero network/disk writes), `--yes` (non-interactive), `--client <id>...`, and `--json`.

### 2. Step-by-step or install-free (`npx`)

```bash
# Step-by-step global workflow
xmemo account login
xmemo doctor
xmemo setup codex          # Preview first with: xmemo setup cursor --dry-run
xmemo status

# Run directly without global install
npx @xmemo/client init
npx @xmemo/client doctor
npx @xmemo/client mcp serve
```

![XMemo CLI setup workflow](./docs/assets/xmemo-cli-workflow.svg)

### Command architecture

1. **Unified resource grammar (`xmemo <resource> <action>`)**:
   - `mcp` (`install`, `remove`, `status`, `config`, `list`, `serve`, `proxy`)
   - `plugin` (`install`, `remove`, `status`, `list`, `info`)
   - `skill` (`install`, `remove`, `status`, `update`)
   - `profile` (`install`, `remove`, `status`, `show`)
   - Composite orchestrators (`xmemo setup`, `xmemo uninstall`, `xmemo status`) coordinate all applicable resources for a client; legacy v1 aliases (`mcp add`, `profile uninstall`, `skill uninstall`) remain supported.
2. **Three-tier Target Resolver**: resolves targets deterministically via (1) explicit `<client>` / `--client` / `--all`, (2) active agent session environment (`CLAUDECODE`, `CODEX_THREAD_ID`, etc.), or (3) local client installation markers—never writing to unverified paths.
3. **Plan, Confirm Once, Apply (`PlanRunner`)**: builds the full cross-resource plan, prints paths/commands/diffs, prompts `[y/N]` once (`--yes` skips, `--dry-run` previews only), and executes idempotently.
4. **Declarative 26-client registry (`src/clients/registry.js`)**: zero hardcoded client IDs inside command handlers; extensible via `registerClient()`.

## Supported integrations

| Client | Recommended command | Default integration |
| --- | --- | --- |
| **Codex** | `xmemo setup codex` | Hosted MCP + behavior profile |
| **Cursor** | `xmemo setup cursor` | Hosted MCP (`--auth oauth` or Bearer token) + behavior profile |
| **VS Code** | `xmemo setup vscode` | Hosted MCP (`servers.XMemo` in `mcp.json`) + OAuth |
| **Claude Code** | `xmemo setup claude-code` | Hosted MCP + behavior profile + optional Skill/Plugin |
| **Copilot CLI** | `xmemo setup copilot` | Local authenticated proxy (or `--auth oauth` direct hosted MCP) |
| **Gemini CLI** | `xmemo setup gemini` | Hosted MCP + OAuth |
| **Antigravity** | `xmemo setup antigravity` | Hosted MCP + OAuth (`antigravity`, `antigravity-ide`, `antigravity2`, `antigravity-cli`) |
| **OpenClaw** | `xmemo setup openclaw` | Native memory plugin (`@xmemo/openclaw-memory@1.1.1`) + Skill |
| **Hermes** | `xmemo setup hermes` | Native memory provider (`hermes-xmemo==1.2.1`) |
| **Kiro** | `xmemo setup kiro` | Native HTTP OAuth (`--auth key` for Bearer token) |
| **Grok** | `xmemo setup grok` | Hosted MCP |
| **Other MCP hosts** | `xmemo mcp config --client generic` | Generated JSON/TOML/YAML template |

The 26-client registry also covers **Claude Desktop**, **Devin Desktop (`windsurf`)**, **Cline**, **Continue**, **JetBrains**, **Zed**, **OpenCode**, **Qwen**, **Trae**, **Trae Solo**, **Kimi Code**, and **Muse Code**, plus config templates for **ChatGPT** (`chatgpt`) and **Autonomous Agents** (`autonomous-agent`). Run `xmemo mcp list --json` for the complete machine-readable catalog. Dedicated editor/agent packages are maintained at [yonro/xmemo-vscode](https://github.com/yonro/xmemo-vscode), [yonro/xmemo-cursor-plugin](https://github.com/yonro/xmemo-cursor-plugin), [yonro/xmemo-claude-plugin](https://github.com/yonro/xmemo-claude-plugin), and [yonro/xmemo-copilot](https://github.com/yonro/xmemo-copilot).

## Connection modes

### 1. Hosted Streamable HTTP MCP (`https://xmemo.dev/mcp`)

OAuth-capable clients authenticate directly in the browser with zero embedded tokens. Token-based clients reference `${XMEMO_KEY}` from the environment rather than writing plaintext secrets into config files:

```json
{
  "mcpServers": {
    "XMemo": {
      "type": "streamable-http",
      "url": "https://xmemo.dev/mcp"
    }
  }
}
```

Always prefer `xmemo setup <client>` so client-specific schema keys (such as VS Code's `servers.XMemo` or OpenCode's `mcp`) and attribution headers are formatted accurately. See [MCP-README.md](./MCP-README.md) for the full 40-tool MCP catalog.

### 2. Local stdio MCP (`xmemo-mcp`)

For local/headless MCP hosts that require `stdio` transport, `xmemo-mcp` (or `xmemo mcp serve`) exposes all 40 tools, 3 prompts, and 2 documentation resources (`xmemo://docs/getting-started`, `xmemo://docs/security`) without requiring a token during discovery, and authenticates tool calls via `XMEMO_KEY` or stored `xmemo account login` credentials:

```json
{
  "mcpServers": {
    "XMemo": {
      "command": "npx",
      "args": ["-y", "--package", "@xmemo/client@0.4.194", "xmemo-mcp"]
    }
  }
}
```

### 3. Native integrations (OpenClaw & Hermes)

`xmemo setup openclaw` and `xmemo setup hermes` install dedicated memory providers (`clawhub:@xmemo/openclaw-memory@1.1.1` and `hermes-xmemo==1.2.1`) without adding a duplicate MCP tool surface. Pass `--with-mcp` to add hosted MCP alongside the native integration, or `--mcp-only` to configure hosted MCP only.

### 4. XMemo Skill (`@xmemo/skill@1.1.54`)

Install the verified XMemo Skill into supported agent skill directories—**Claude Code** (`~/.claude/skills/xmemo-memory` or `--project` `.claude/skills/xmemo-memory`), **Codex** (`~/.codex/skills/xmemo-memory`), and **OpenClaw** (`~/.openclaw/skills/xmemo`); all other 23 registry clients currently set `skillDir: null` unless `--dir <path>` is passed.

- Verifies npm tarball SHA-512 SRI integrity before extraction; supports offline `--from <dir|tgz>` and `--version <semver|latest>`.
- Refuses to overwrite existing installs without `--force` (which backs up prior installs under `~/.xmemo/backups/skills/`), and `skill remove` refuses non-XMemo directories.
- **Zero-Node / standalone HTTPS installers** (`https://xmemo.dev/skill/install` for POSIX `sh`, `https://xmemo.dev/skill/install.ps1` for PowerShell):

```bash
# POSIX sh (Claude Code / Codex)
curl -fsSL https://xmemo.dev/skill/install | XMEMO_SKILL_AGENT=claude-code sh
curl -fsSL https://xmemo.dev/skill/install | XMEMO_SKILL_AGENT=codex sh

# Windows PowerShell
$env:XMEMO_SKILL_AGENT="codex"; irm https://xmemo.dev/skill/install.ps1 | iex
```

### 5. Verified agent plugins (`xmemo plugin`)

`xmemo plugin` manages host-native extensions from a static, commit-pinned index (`src/plugins/index.json`)—strictly separate from `xmemo skill`:

| Plugin ID | Platform | Kind | Status | Summary |
| --- | --- | --- | --- | --- |
| `openclaw` | OpenClaw | `native-cli` | Stable | `clawhub:@xmemo/openclaw-memory@1.1.1` |
| `hermes` | Hermes Agent | `native-cli` | Stable | `hermes plugins install xmemo` / `hermes-xmemo==1.2.1` |
| `claude-code` | Claude Code | `git-dir` | Preview | Commit-verified clone (`9f87488`) into `~/.xmemo/plugins/claude-code` |
| `cursor` | Cursor | `marketplace` | Preview | Cursor Marketplace plugin (`v1.0.2`) |
| `gemini-cli` | Gemini CLI | `native-cli` | Preview | `gemini extensions install` pinned to commit `39e25b1` |
| `deepseek-dsh` | DeepSeek DSH | `native-cli` | Preview | `dsh-xmemo@0.1.0` (`--profile <name>` required) |
| `kiro` | Kiro | `manual` | Preview | Kiro Power import (`yonro/xmemo-kiro-power`) |
| `vscode` | VS Code | `manual` | Preview | VSIX install steps (`yonro/xmemo-vscode`) |
| `chatgpt-codex` | ChatGPT / Codex | `marketplace` | Preview | OpenAI / Codex plugin (`yonro/xmemo-chatgpt-plugin`) |
| `cindy` | Cindy | `manual` | Preview | Native memory package (`yonro/xmemo-cindy-plugin`) |
| `codex` | Codex | `mcp` | Preview | Dedicated Codex MCP setup (`yonro/xmemo-codex-plugin`) |

Unknown IDs and arbitrary URLs are rejected (exit code `2`), child installer processes scrub `XMEMO_KEY` / token env vars, and `git-dir` installs verify `HEAD` SHA byte-for-byte before completion.

## Account and authentication

Manage device OAuth login, stored credentials, principal inspection, and token imports via `xmemo account`:

```bash
xmemo account login                                                  # Browser device flow (default scopes include memory:read, memory:write, memory:restore, knowledge:read)
xmemo account status --verify                                        # Verify stored or environment credential against the service
xmemo account whoami                                                 # Inspect authenticated principal, scopes, and plan
xmemo account usage                                                  # Inspect workspace quota and usage metrics
printf '%s\n' "$TOKEN" | xmemo account token add --from-stdin --allow-plaintext
xmemo account logout --yes                                           # Remove CLI-owned credentials.json only (preserves IDE configs)
```

- **Legacy aliases**: `xmemo login`, `xmemo auth status`, `xmemo auth-status`, and `xmemo token <status|add|set>` remain supported (printing a one-line stderr hint in interactive human mode only).
- **Universal `--json` contract**: every CLI command supports `--json`, emitting a single parseable JSON object on `stdout` (`ok: true` with exit `0`, or `{ schemaVersion: "1", ok: false, command, data: null, error: { code, message, ... } }` with a deterministic non-zero exit code).

## Command reference

<details>
<summary><strong>1. Onboarding & client setup</strong></summary>

```bash
xmemo init [--client <id>...] [--yes] [--dry-run] [--json]
xmemo start [--json]

xmemo setup [<client>...] [--auth oauth|key] [--url <url>] [--no-profile] [--with-mcp|--mcp-only] [--dry-run] [--yes] [--force] [--json]
xmemo setup --all [--write] [--profile] [--force] [--json]

xmemo mcp install <client-id> [--auth oauth|key] [--config <path>] [--dry-run] [--write] [--json]
xmemo mcp remove <client-id> [--config <path>] [--dry-run] [--yes] [--json]
xmemo mcp status [<client-id>] [--json]
xmemo mcp config --client <client-id> [--base-url <url>] [--json]
xmemo mcp list [--json]
xmemo mcp serve
xmemo mcp proxy [--port 8765] [--base-url <url>]

xmemo profile install <client-id> [--target <path>] [--dry-run] [--json]
xmemo profile remove <client-id> [--target <path>] [--dry-run] [--yes] [--json]
xmemo profile status [<client-id>] [--target <path>] [--json]
xmemo profile show <client-id> [--target <path>] [--json]
```

</details>

<details>
<summary><strong>2. Skills & agent plugins</strong></summary>

```bash
xmemo skill install [--client <id>|--all] [--project|--global] [--dir <path>] [--from <dir|tgz>] [--version <ver>] [--dry-run] [--yes] [--force] [--json]
xmemo skill update [--client <id>|--all] [--project] [--yes] [--json]
xmemo skill remove --client <id> [--project] [--dry-run] [--yes] [--json]
xmemo skill status [--client <id>|--all] [--json]

xmemo plugin list [--all] [--json]
xmemo plugin info <id> [--json]
xmemo plugin install <id> [--profile <name>] [--dir <path>] [--open] [--dry-run] [--yes] [--json]
xmemo plugin remove <id> [--dir <path>] [--dry-run] [--yes] [--json]
xmemo plugin status [<id>] [--all] [--json]
```

</details>

<details>
<summary><strong>3. Memory, projects, context & session continuity</strong></summary>

```bash
xmemo memory add --content "Remember this" --path notes/example --json
xmemo memory search "example" [--project <name>] [--limit <n>] --json
xmemo memory read <id> [--offset <n>] [--limit <n>] --json
xmemo memory update <id> --content "Updated" [--expected-version <n>] [--if-match <etag>] --json
xmemo memory stats [--group-by memory_type] --json
xmemo memory relationships <id> [--limit <n>] [--cursor <cursor>] --json
xmemo memory list [--path-prefix <prefix>] [--project <name>] [--query <text>] [--type <type>] [--all] [--limit <n>] [--offset <n>] --json
xmemo memory delete <id> [--reason <text>] --yes --json
xmemo memory restore <id> --yes --json
xmemo memory import --file memories.jsonl [--dry-run] [--idempotency-key <key>] [--yes] --json
xmemo memory ledger-delete --id <transaction-uuid> --yes --json

xmemo project context <project-id> [--team <id>] --json
xmemo project todo list <project-id> [--status <status>] [--cursor <cursor>] --json
xmemo project todo add <project-id> --content "Review API contract" --json
xmemo project todo update <project-id> <todo-id> --action complete --json
xmemo project decision list <project-id> [--status <status>] [--cursor <cursor>] --json
xmemo project decision add <project-id> --context "Select public contract scope" --json
xmemo project decision update <project-id> <decision-id> --action resolve --resolution "Approved" --json

xmemo context recall "resume this task" [--include-knowledge] [--token-budget <n>] --json
xmemo state save --current-task "ship the client" --next-action "run tests" --json
xmemo state restore --json
xmemo restart snapshot --json
xmemo restart restore [--snapshot-id <id>] (--preview | --apply --yes) --json
```

</details>

<details>
<summary><strong>4. Knowledge bases, Dream & Cloud Skills</strong></summary>

```bash
xmemo knowledge add --base <base-id> --file ./guide.pdf --title "Guide" --json
xmemo knowledge search "setup" --base <base-id> --json
xmemo knowledge read <item-id> --json > knowledge-view.json
xmemo knowledge update <item-id> --text "Updated" --from knowledge-view.json --publish --yes --json

xmemo dream preview [--window-days <n>] [--wait] --json
xmemo dream list [--limit <n>] [--status <status>] [--team <id>] --json
xmemo dream show <run-id> --json > dream-view.json
xmemo dream digest (<run-id>|--latest) [--kind <kind>] --json
xmemo dream feed [--limit <n>] [--kind <kind>] --json
xmemo dream apply <run-id> --item <candidate-id> --from dream-view.json --yes --json
xmemo dream cancel <run-id> --yes --json

xmemo cloud-skill list --json
xmemo cloud-skill add --file ./SKILL.md --json
xmemo cloud-skill show <skill-id> --json > skill-view.json
xmemo cloud-skill render <skill-id> --json
xmemo cloud-skill update <skill-id> --from skill-view.json --file ./SKILL.md --json
xmemo cloud-skill run <skill-id> --input ./args.json --from skill-view.json --yes --json
```

Knowledge update, Dream apply, and Cloud Skill update/run bind to the `readReceipt` from a saved `read`/`show` envelope (CAS revision safety) so the CLI never overwrites unseen server changes. Set `XMEMO_KNOWLEDGE_BASE_ID` for a default knowledge base, or request extended login scopes via `xmemo account login --scopes memory:read,memory:write,memory:delete,memory:restore,knowledge:read,knowledge:write`.

</details>

<details>
<summary><strong>5. Account, diagnostics & maintenance</strong></summary>

```bash
xmemo account login [--base-url <url>] [--scopes <csv>] [--allow-plaintext] [--json]
xmemo account logout [--dry-run] [--yes] [--json]
xmemo account status [--verify] [--base-url <url>] [--json]
xmemo account whoami [--json]
xmemo account usage [--json]
xmemo account token status [--verify] [--json]
xmemo account token add --from-stdin --allow-plaintext [--json]
xmemo account token set --from-stdin [--allow-plaintext] [--json]

xmemo doctor [--services [memory,dream,knowledge,cloud-skill]] [--discovery] [--base-url <url>] [--json]
xmemo doctor --client <client-id> [--config <path>] [--smoke] [--auth oauth|key] [--fix] [--json]
xmemo status [<client>] [--url <url>] [--json]
xmemo update [--dry-run] [--json]
xmemo uninstall (<client>|--all) [--profiles] [--dry-run] [--yes] [--json]
xmemo env [--example] [--shell bash|powershell|cmd] [--json]
xmemo privacy [--json]
xmemo --version [--check] [--json]
```

</details>

Run `xmemo help` or `xmemo <command> --help` (`--json` supported for service command schemas) for complete options.

## Security by default

| Control | Default behavior |
| --- | --- |
| **Telemetry** | Zero CLI analytics or usage telemetry |
| **Credential redaction** | Token values (`mos_...`, Bearer headers, OpenClaw sentinels, URL credentials) are redacted from output and error echoes |
| **Project files** | Generated client configs reference `${XMEMO_KEY}` or OAuth; plaintext secrets are never embedded |
| **Origin binding** | Stored and environment tokens are origin-guarded (HTTPS required; HTTP allowed only on loopback; cross-origin token leakage blocked) |
| **Discovery** | `doctor`, `discovery show`, and local `xmemo-mcp` tool listing send no token |
| **Safe mutations** | Setup/removal support `--dry-run`; destructive or state-restoring actions require `--yes` and/or `readReceipt` CAS |
| **Local credential file** | Stored as unencrypted plaintext with `0600` owner permissions only after interactive consent or explicit `--allow-plaintext` |
| **Package boundary** | Strict `package.json#files` allowlist (`bin/`, `docs/assets/`, `src/`, `README.md`, `README_CN.md`, `LICENSE`) — excludes `.github/`, `scripts/`, `skills/`, `docs/product/`, `docs/maintainers/`, `test/`, and private server code |

Inspect environment precedence and local privacy guarantees at any time with `xmemo env example --shell bash` and `xmemo privacy`. For private or self-hosted deployments, set `XMEMO_URL` (and `XMEMO_TRUSTED_ORIGIN` when authorizing environment tokens for a custom origin) or pass `--url <service-url>`.

## Versioning and releases

This repository manages decoupled release tracks verified by `node scripts/check-release-version.mjs` and published from tagged commits via GitHub Actions:

- **CLI (`@xmemo/client`)**: versioned in `package.json`, `package-lock.json`, and `server.json.packages[0].version`. Tagged as `cli-vX.Y.Z` and published to npm with OIDC trusted publishing (`npm publish --provenance`, no static `NPM_TOKEN`).
- **Standalone Skill (`@xmemo/skill` / `xmemo`)**: versioned in `skills/xmemo/scripts/xmemo-skill.mjs` (`SKILL_VERSION`). Tagged as `skill-vX.Y.Z` and distributed via [ClawHub](https://clawhub.ai/skill/xmemo), npm, and `https://xmemo.dev/v1/skill/package`.
- **Hosted MCP Registry metadata**: versioned in top-level `server.json.version` and `lhm.plugin.json` following the deployed XMemo service, tagged as `mcp-vX.Y.Z`.

Local development & release verification:

```bash
npm install
npm run lint
npm run release:check
npm test
npm run pack:dry-run
```

## Documentation and support

| Resource | Link |
| --- | --- |
| **Quickstart** | [docs.xmemo.dev/docs/quickstart](https://docs.xmemo.dev/docs/quickstart) |
| **MCP overview & client guides** | [docs.xmemo.dev/docs/mcp/overview](https://docs.xmemo.dev/docs/mcp/overview) · [MCP-README.md](./MCP-README.md) |
| **Tool reference** | [docs.xmemo.dev/docs/tools/remember](https://docs.xmemo.dev/docs/tools/remember) |
| **Public REST API** | [docs.xmemo.dev/docs/api/authentication](https://docs.xmemo.dev/docs/api/authentication) |
| **Troubleshooting & `llms.txt`** | [docs.xmemo.dev/docs/troubleshooting](https://docs.xmemo.dev/docs/troubleshooting) · [xmemo.dev/llms.txt](https://xmemo.dev/llms.txt) |
| **Contributing & issues** | [ADDING_CLIENTS.md](./ADDING_CLIENTS.md) · [GitHub Issues](https://github.com/yonro/memory-os-cli/issues) · [Releases](https://github.com/yonro/memory-os-cli/releases) |

## License

[MIT](./LICENSE) © 2025–2026 Yonro
