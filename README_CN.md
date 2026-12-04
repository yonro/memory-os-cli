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

XMemo 是专为 AI 智能体打造的用户私有记忆操作系统（User-owned Memory OS）：提供跨会话持久记忆、项目上下文与工作状态连续性，具备智能体身份归属、数据溯源与细粒度访问治理，通过 MCP、CLI 以及公开 REST API 接口供各类 AI 客户端共享。

[English](README.md) · [简体中文](README_CN.md) | [完整文档](https://docs.xmemo.dev/) · [托管版 MCP](https://xmemo.dev/mcp)

[快速开始](#快速开始) · [超越 MCP](#超越-mcp) · [XMemo CLI](#xmemo-cli) · [支持的客户端集成](#支持的客户端集成) · [连接模式](#连接模式) · [账号与身份认证](#账号与身份认证) · [命令参考](#命令参考) · [默认安全隐私原则](#默认安全隐私原则) · [版本与发布](#版本与发布)

---

## 超越 MCP

MCP 是 XMemo 的一种接入界面，而非产品的边界。XMemo 在多种工具与运行时之间提供持久、受治理且可跨智能体共享的记忆操作层：

- **[持久记忆 (Persistent Memory)](https://docs.xmemo.dev/docs/tools/remember)**：在不同会话间存储、检索、更新、浏览与软删除持久事实、用户偏好与运维知识。
- **[上下文召回 (Context Recall)](https://docs.xmemo.dev/docs/tools/recall-context)**：按需召回精准上下文，支持 Token 预算控制与关联文档挂载展开。
- **[会话连续性与工作状态 (Session Continuity)](https://docs.xmemo.dev/docs/guides/resume-and-handoff)**：重启快照（Restart Snapshot）与工作状态存取，支持智能体跨进程与跨会话无缝恢复任务。
- **[项目上下文与决策记录 (Project Context & Decisions)](https://docs.xmemo.dev/docs/concepts/projects)**：在智能体工作流中维护项目级持久事实、[待办事项 (TODOs)](https://docs.xmemo.dev/docs/tools/todos) 与关键架构决策记录。
- **[智能体身份与溯源 (Agent Identity & Provenance)](https://docs.xmemo.dev/docs/concepts/provenance-attribution)**：通过[智能体实例归属 (Agent Attribution)](https://docs.xmemo.dev/docs/concepts/agent-identity) 追踪单条记忆记录的作者与来源，避免凭据混淆。
- **[权限治理 (Governed Access)](https://docs.xmemo.dev/docs/concepts/scopes)**：细粒度 Scoped Tokens、客户端原生 OAuth、软/硬删除以及敏感记忆治理（参见[数据治理机制](https://docs.xmemo.dev/docs/concepts/governance-retention)）。
- **原生集成与技能 (Native Integrations & Skill)**：为 [OpenClaw](https://docs.xmemo.dev/docs/connect/openclaw)、[Hermes](https://docs.xmemo.dev/docs/connect/hermes)、[XMemo Skill](https://docs.xmemo.dev/docs/skills/quickstart)（[ClawHub](https://clawhub.ai/skill/xmemo)）与 [DeepSeek DSH](https://docs.xmemo.dev/docs/connect/deepseek-harness)（Preview）提供专有接入方案。
- **统一访问界面**：支持通过 [Model Context Protocol (MCP)](https://docs.xmemo.dev/docs/mcp/overview)、本地命令行 CLI（`xmemo`）与公开 [REST API](https://docs.xmemo.dev/docs/api/authentication) 接口连接。

*预览功能：[云端技能 (Cloud Skills)](https://docs.xmemo.dev/docs/concepts/cloud-skills)；[Dream 记忆整理](https://docs.xmemo.dev/docs/concepts/dream-reflection)（默认关闭）；[团队空间 (Teams)](https://docs.xmemo.dev/docs/capabilities/teams)（商业版计划尚未推出）。[知识库 (Knowledge Bases)](https://docs.xmemo.dev/docs/concepts/knowledge-bases) 在账户开通后可用。*

## XMemo CLI

[`@xmemo/client`](https://www.npmjs.com/package/@xmemo/client) 是将各类 AI 工具连接到 [XMemo](https://xmemo.dev) 并调用公开 REST API 的零依赖官方控制面。本仓库包含：

- **`@xmemo/client` CLI 与 `xmemo-mcp` 本地服务端**：提供初始化向导、环境诊断、行为规范（Profile）、MCP 传输代理，以及全套服务端命令（`memory`、`project`、`context`、`state`、`restart`、`knowledge`、`dream`、`cloud-skill`、`account`）。
- **XMemo Skill 与已验证插件索引**：独立智能体技能包（`skills/xmemo`，同时发布为 `@xmemo/skill`）与版本锁定的宿主插件注册表（`src/plugins/index.json`）。
- **注册表与市场元数据**：维护 MCP Registry（`server.json`）、LobeHub（`lhm.plugin.json`）与 Context7（`context7.json`）标准描述文件。GitHub Copilot App 插件独立维护于 [yonro/xmemo-copilot](https://github.com/yonro/xmemo-copilot)；XMemo 云端托管服务代码属于私有仓库，不在此公开分发。

![XMemo CLI 架构图](./docs/assets/xmemo-cli-architecture.svg)

| 属性 | 说明 |
| --- | --- |
| **NPM 包名** | [`@xmemo/client`](https://www.npmjs.com/package/@xmemo/client) |
| **主命令** | `xmemo`（等价别名：`client`、`memory-os`） |
| **本地 MCP 命令** | `xmemo-mcp`（等价于 `xmemo mcp serve`） |
| **托管版 MCP** | `https://xmemo.dev/mcp` |
| **运行环境** | Node.js 22.22.0 或更高版本 |
| **开源协议** | MIT |

## 快速开始

### 1. 引导式一键初始化 (`xmemo init`)

```bash
npm install -g @xmemo/client
xmemo init
```

`xmemo init`（别名：`xmemo start`）在一个统一执行计划中完成账号登录、本地客户端检测、MCP 配置、行为规范 Profile、Skill 与宿主插件安装。常用参数：`--dry-run`（仅预览计划，零网络/磁盘写入）、`--yes`（免交互确认）、`--client <id>...`、`--json`。

### 2. 分步配置或免安装运行 (`npx`)

```bash
# 分步手动配置
xmemo account login
xmemo doctor
xmemo setup codex          # 写入前可先预览：xmemo setup cursor --dry-run
xmemo status

# 无需全局安装，通过 npx 即时运行
npx @xmemo/client init
npx @xmemo/client doctor
npx @xmemo/client mcp serve
```

![XMemo CLI 配置工作流](./docs/assets/xmemo-cli-workflow.svg)

### 命令架构设计

1. **统一资源语法 (`xmemo <resource> <action>`)**：
   - `mcp`（`install`、`remove`、`status`、`config`、`list`、`serve`、`proxy`）
   - `plugin`（`install`、`remove`、`status`、`list`、`info`）
   - `skill`（`install`、`remove`、`status`、`update`）
   - `profile`（`install`、`remove`、`status`、`show`）
   - 组合编排命令（`xmemo setup`、`xmemo uninstall`、`xmemo status`）按客户端声明自动编排各资源；旧版别名（`mcp add`、`profile uninstall`、`skill uninstall`）保持完整兼容。
2. **三级目标解析器 (Target Resolver)**：按（1）显式 `<client>` / `--client` / `--all`、（2）当前智能体会话环境变量（`CLAUDECODE`、`CODEX_THREAD_ID` 等）、（3）本地客户端安装路径标记的确定性优先级解析目标，绝不静默写入未验证路径。
3. **规划、单次确认、幂等执行 (`PlanRunner`)**：先展示完整变更路径、执行命令与 Unified Diff，全流程仅提示一次 `[y/N]`（支持 `--yes` 与 `--dry-run`），重复运行自动识别最新状态并提示 `Nothing to do`。
4. **26 客户端声明式注册表 (`src/clients/registry.js`)**：命令层零客户端 ID 硬编码，支持通过 `registerClient()` 动态扩展。

## 支持的客户端集成

| 客户端 | 推荐配置命令 | 默认连接方式 |
| --- | --- | --- |
| **Codex** | `xmemo setup codex` | 托管 MCP + 行为规范 Profile |
| **Cursor** | `xmemo setup cursor` | 托管 MCP（支持 `--auth oauth` 或 Bearer Token）+ 行为规范 Profile |
| **VS Code** | `xmemo setup vscode` | 托管 MCP（`mcp.json` 中 `servers.XMemo`）+ OAuth |
| **Claude Code** | `xmemo setup claude-code` | 托管 MCP + 行为规范 Profile + 可选 Skill/Plugin |
| **Copilot CLI** | `xmemo setup copilot` | 本地认证代理（或 `--auth oauth` 直连托管 MCP） |
| **Gemini CLI** | `xmemo setup gemini` | 托管 MCP + OAuth |
| **Antigravity** | `xmemo setup antigravity` | 托管 MCP + OAuth（覆盖 `antigravity`、`antigravity-ide`、`antigravity2`、`antigravity-cli`） |
| **OpenClaw** | `xmemo setup openclaw` | 原生记忆插件（`@xmemo/openclaw-memory@1.1.1`）+ Skill |
| **Hermes** | `xmemo setup hermes` | 原生记忆提供者（`hermes-xmemo==1.2.1`） |
| **Kiro** | `xmemo setup kiro` | 原生 HTTP OAuth（`--auth key` 切换为 Bearer Token） |
| **Grok** | `xmemo setup grok` | 托管 MCP |
| **其他 MCP 宿主** | `xmemo mcp config --client generic` | 生成标准 JSON/TOML/YAML 模板 |

26 客户端注册表同时覆盖 **Claude Desktop**、**Devin Desktop (`windsurf`)**、**Cline**、**Continue**、**JetBrains**、**Zed**、**OpenCode**、**Qwen**、**Trae**、**Trae Solo**、**Kimi Code** 与 **Muse Code**，并提供 **ChatGPT**（`chatgpt`）与 **自主智能体**（`autonomous-agent`）配置模板。运行 `xmemo mcp list --json` 可导出完整机器可读目录。各平台独立插件仓库参见：[yonro/xmemo-vscode](https://github.com/yonro/xmemo-vscode)、[yonro/xmemo-cursor-plugin](https://github.com/yonro/xmemo-cursor-plugin)、[yonro/xmemo-claude-plugin](https://github.com/yonro/xmemo-claude-plugin) 与 [yonro/xmemo-copilot](https://github.com/yonro/xmemo-copilot)。

## 连接模式

### 1. 托管版 Streamable HTTP MCP (`https://xmemo.dev/mcp`)

支持 MCP OAuth 的客户端可直接在浏览器中完成授权，配置文件零密钥；Token 模式客户端通过环境变量引用 `${XMEMO_KEY}`，绝不在仓库或配置文件中硬编码明文密钥：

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

建议优先运行 `xmemo setup <client>` 自动生成符合目标客户端 Schema（如 VS Code 的 `servers.XMemo` 或 OpenCode 的 `mcp`）与设备归因头的配置。完整的 40 项 MCP 工具目录请参阅 [MCP-README_CN.md](./MCP-README_CN.md)。

### 2. 本地 stdio MCP (`xmemo-mcp`)

面向仅支持本地 `stdio` 传输的无头或命令行宿主，`xmemo-mcp`（等价于 `xmemo mcp serve`）在无需 Token 的发现阶段安全暴露全部 40 个工具、3 个 Prompt 与 2 个内置文档资源（`xmemo://docs/getting-started`、`xmemo://docs/security`），并在实际调用工具时读取 `XMEMO_KEY` 或 `xmemo account login` 本地凭据：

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

### 3. 原生集成（OpenClaw 与 Hermes）

`xmemo setup openclaw` 与 `xmemo setup hermes` 默认安装专有记忆提供者（`clawhub:@xmemo/openclaw-memory@1.1.1` 与 `hermes-xmemo==1.2.1`），避免与 MCP 产生重复工具面。如需同时挂载托管 MCP 可附加 `--with-mcp`，仅配置托管 MCP 可使用 `--mcp-only`。

### 4. XMemo Skill (`@xmemo/skill@1.1.54`)

将经过完整性校验的 XMemo Skill 安装到智能体技能目录：**Claude Code**（`~/.claude/skills/xmemo-memory` 或项目级 `--project` `.claude/skills/xmemo-memory`）、**Codex**（`~/.codex/skills/xmemo-memory`）与 **OpenClaw**（`~/.openclaw/skills/xmemo`）；其余 23 个注册表客户端默认 `skillDir: null`（可通过 `--dir <path>` 指定自定义目录）。

- 解压前强制校验 npm Tarball SHA-512 SRI 摘要；支持离线源 `--from <dir|tgz>` 与版本指定 `--version <semver|latest>`。
- 未传 `--force` 时拒绝覆盖已有目录（`--force` 会先备份至 `~/.xmemo/backups/skills/`），`skill remove` 严格拒绝删除非 XMemo 管理的目录。
- **无 Node 环境独立安装脚本**（POSIX `sh`：`https://xmemo.dev/skill/install`；PowerShell：`https://xmemo.dev/skill/install.ps1`）：

```bash
# POSIX sh（Claude Code / Codex）
curl -fsSL https://xmemo.dev/skill/install | XMEMO_SKILL_AGENT=claude-code sh
curl -fsSL https://xmemo.dev/skill/install | XMEMO_SKILL_AGENT=codex sh

# Windows PowerShell
$env:XMEMO_SKILL_AGENT="codex"; irm https://xmemo.dev/skill/install.ps1 | iex
```

### 5. 智能体原生插件 (`xmemo plugin`)

`xmemo plugin` 基于内置静态锁定索引（`src/plugins/index.json`）管理各宿主扩展插件，与 `xmemo skill` 职责严格分离：

| 插件 ID | 目标平台 | 类型 | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| `openclaw` | OpenClaw | `native-cli` | Stable | `clawhub:@xmemo/openclaw-memory@1.1.1` |
| `hermes` | Hermes Agent | `native-cli` | Stable | `hermes plugins install xmemo` / `hermes-xmemo==1.2.1` |
| `claude-code` | Claude Code | `git-dir` | Preview | 校验 Commit `9f87488` 克隆至 `~/.xmemo/plugins/claude-code` |
| `cursor` | Cursor | `marketplace` | Preview | Cursor 插件市场（`v1.0.2`） |
| `gemini-cli` | Gemini CLI | `native-cli` | Preview | `gemini extensions install` 锁定 Commit `39e25b1` |
| `deepseek-dsh` | DeepSeek DSH | `native-cli` | Preview | `dsh-xmemo@0.1.0`（需指定 `--profile <name>`） |
| `kiro` | Kiro | `manual` | Preview | Kiro Power 导入指引（`yonro/xmemo-kiro-power`） |
| `vscode` | VS Code | `manual` | Preview | VSIX 安装指引（`yonro/xmemo-vscode`） |
| `chatgpt-codex` | ChatGPT / Codex | `marketplace` | Preview | OpenAI / Codex 插件（`yonro/xmemo-chatgpt-plugin`） |
| `cindy` | Cindy | `manual` | Preview | 原生记忆插件包（`yonro/xmemo-cindy-plugin`） |
| `codex` | Codex | `mcp` | Preview | Codex 专用 MCP 集成（`yonro/xmemo-codex-plugin`） |

未知插件 ID 或外部任意 URL 均直接拒绝（退出码 `2`）；子进程执行前自动剥离 `XMEMO_KEY` 等敏感令牌环境变量；`git-dir` 类型插件在检出后逐字节比对 `HEAD` Commit SHA，不匹配立即清理。

## 账号与身份认证

通过 `xmemo account` 统一管理浏览器设备登录、本地凭据状态、主体身份查询与标准输入 Token 导入：

```bash
xmemo account login                                                  # 浏览器设备授权（默认包含 memory:read, memory:write, memory:restore, knowledge:read）
xmemo account status --verify                                        # 在线校验本地或环境变量凭据有效性
xmemo account whoami                                                 # 查看当前认证主体、授权 Scope 与订阅套餐
xmemo account usage                                                  # 查看当前工作区配额与资源用量
printf '%s\n' "$TOKEN" | xmemo account token add --from-stdin --allow-plaintext
xmemo account logout --yes                                           # 仅移除 CLI 托管的 credentials.json（保留各编辑器 MCP 配置）
```

- **向后兼容别名**：`xmemo login`、`xmemo auth status`、`xmemo auth-status` 与 `xmemo token <status|add|set>` 完整保留（仅在交互式人类可读模式下向 `stderr` 输出一行迁移提示）。
- **全局 `--json` 契约**：所有命令与子命令均支持 `--json`，在 `stdout` 输出单条合法 JSON 信封（成功返回 `ok: true` 与退出码 `0`；失败返回 `{ schemaVersion: "1", ok: false, command, data: null, error: { code, message, ... } }` 及确定性非零退出码）。

## 命令参考

<details>
<summary><strong>1. 初始化与客户端接入</strong></summary>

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
<summary><strong>2. Skill 与智能体插件</strong></summary>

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
<summary><strong>3. 记忆、项目工作流、上下文与会话恢复</strong></summary>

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
<summary><strong>4. 知识库、Dream 整理与云端技能 (Cloud Skills)</strong></summary>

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

`knowledge update`、`dream apply` 以及 `cloud-skill update/run` 均强制绑定前置 `read`/`show` 结果中的 `readReceipt`（CAS 乐观并发保护），防止静默覆盖远端新版本。可通过 `XMEMO_KNOWLEDGE_BASE_ID` 配置默认知识库，或通过 `xmemo account login --scopes memory:read,memory:write,memory:delete,memory:restore,knowledge:read,knowledge:write` 显式申请扩展授权。

</details>

<details>
<summary><strong>5. 账号、健康诊断与日常维护</strong></summary>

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

运行 `xmemo help` 或 `xmemo <command> --help`（服务端命令支持 `--help --json` 导出契约 Schema）查看完整参数说明。

## 默认安全隐私原则

| 安全控制项 | 默认行为 |
| --- | --- |
| **无遥测追踪** | CLI 与本地 MCP 服务端零使用统计、零遥测上报 |
| **敏感凭据脱敏** | Token 值（`mos_...`、Bearer 头、OpenClaw 哨兵令牌、URL 内嵌凭据）在终端与错误回显中全面脱敏 |
| **项目配置零明文** | 生成的客户端配置仅引用 `${XMEMO_KEY}` 或走 OAuth，绝不硬编码真实密钥 |
| **严格来源绑定** | 本地与环境变量凭据强制执行 Origin 校验（仅允许 HTTPS，HTTP 仅限本机回环地址，阻断跨源凭据泄露） |
| **匿名安全探测** | `doctor`、`discovery show` 与 `xmemo-mcp` 工具列表阶段均不携带任何认证令牌 |
| **受控写入与恢复** | 配置与卸载均支持 `--dry-run`；删除与快照恢复强制要求 `--yes` 或 `readReceipt` 校验 |
| **本地凭据存储** | 凭据文件以未加密明文存储并设置 `0600` 仅属主可读写权限；交互模式需用户确认，非交互写入必须显式传入 `--allow-plaintext` |
| **严格发布白名单** | `package.json#files` 仅允许发布 `bin/`、`docs/assets/`、`src/`、`README.md`、`README_CN.md`、`LICENSE`；排除 `.github/`、`scripts/`、`skills/`、`docs/product/`、`docs/maintainers/`、`test/` 与私有服务端代码 |

随时可运行 `xmemo env example --shell bash` 与 `xmemo privacy` 查看凭据优先级与隐私策略。私有化部署可通过 `XMEMO_URL`（搭配环境变量令牌时需同时设置精确匹配的 `XMEMO_TRUSTED_ORIGIN`）或 `--url <service-url>` 指定服务端地址。

## 版本与发布

本仓库维护多条相互解耦的版本发布轨道，由 `node scripts/check-release-version.mjs` 校验并通过 GitHub Actions 基于精确 Git Tag 构建发布：

- **CLI (`@xmemo/client`)**：版本定义于 `package.json`、`package-lock.json` 与 `server.json.packages[0].version`；Tag 规范为 `cli-vX.Y.Z`，通过 npm OIDC Trusted Publishing（`npm publish --provenance`，无静态 `NPM_TOKEN`）自动发布。
- **独立技能包 (`@xmemo/skill` / `xmemo`)**：版本定义于 `skills/xmemo/scripts/xmemo-skill.mjs`（`SKILL_VERSION`）；Tag 规范为 `skill-vX.Y.Z`，同步分发至 [ClawHub](https://clawhub.ai/skill/xmemo)、npm 与 `https://xmemo.dev/v1/skill/package`。
- **托管 MCP 注册表元数据**：版本定义于顶层 `server.json.version` 与 `lhm.plugin.json`（跟随线上 XMemo 主服务版本），Tag 规范为 `mcp-vX.Y.Z`。

本地开发与发版前门禁校验：

```bash
npm install
npm run lint
npm run release:check
npm test
npm run pack:dry-run
```

## 文档与支持

| 资源 | 链接 |
| --- | --- |
| **快速上手指南** | [docs.xmemo.dev/docs/quickstart](https://docs.xmemo.dev/docs/quickstart) |
| **MCP 接入概览与客户端指南** | [docs.xmemo.dev/docs/mcp/overview](https://docs.xmemo.dev/docs/mcp/overview) · [MCP-README_CN.md](./MCP-README_CN.md) |
| **工具参考手册** | [docs.xmemo.dev/docs/tools/remember](https://docs.xmemo.dev/docs/tools/remember) |
| **公开 REST API** | [docs.xmemo.dev/docs/api/authentication](https://docs.xmemo.dev/docs/api/authentication) |
| **故障排查与 `llms.txt`** | [docs.xmemo.dev/docs/troubleshooting](https://docs.xmemo.dev/docs/troubleshooting) · [xmemo.dev/llms.txt](https://xmemo.dev/llms.txt) |
| **贡献指南与反馈** | [ADDING_CLIENTS.md](./ADDING_CLIENTS.md) · [GitHub Issues](https://github.com/yonro/memory-os-cli/issues) · [Releases](https://github.com/yonro/memory-os-cli/releases) |

## 开源协议

[MIT](./LICENSE) © 2025–2026 Yonro
