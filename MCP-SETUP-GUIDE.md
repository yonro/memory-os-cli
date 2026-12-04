# XMemo MCP 配置教程

> 📖 **官方完整接入文档**：[https://docs.xmemo.dev/docs/mcp/overview](https://docs.xmemo.dev/docs/mcp/overview)

## 快速开始（3 步）

### 第 1 步：获取 XMemo Token

访问 [https://xmemo.dev](https://xmemo.dev) 注册账号，获取你的 API Key（Token）。

### 第 2 步：配置环境变量

**macOS / Linux (Bash/Zsh)**：

```bash
export XMEMO_KEY="your-xmemo-token-here"
export XMEMO_AGENT_ID="your-client-name"              # 可选，如 claude-code, cursor
export XMEMO_AGENT_INSTANCE_ID="xmemo-my-workstation" # 可选，建议使用固定设备标识（不要每次启动重新生成）
```

**Windows (PowerShell)**：

```powershell
$env:XMEMO_KEY = "your-xmemo-token-here"
$env:XMEMO_AGENT_ID = "your-client-name"
$env:XMEMO_AGENT_INSTANCE_ID = "xmemo-my-workstation"
```

**Windows (CMD)**：

```cmd
set XMEMO_KEY=your-xmemo-token-here
set XMEMO_AGENT_ID=your-client-name
set XMEMO_AGENT_INSTANCE_ID=xmemo-my-workstation
```

> 💡 **推荐做法**：直接运行 `xmemo setup <client>`，CLI 会自动生成并持久化稳定的本机随机 UUID 实例标识，无需手动维护 `XMEMO_AGENT_INSTANCE_ID`。

### 第 3 步：添加 MCP 配置

根据你的客户端类型，将配置添加到对应的 MCP 配置文件中。

---

## 各客户端配置详情

### Kimi Code

> 官方文档：[XMemo MCP 概览](https://docs.xmemo.dev/docs/mcp/overview)

配置文件：`~/.kimi-code/mcp.json`

```json
{
  "mcpServers": {
    "XMemo": {
      "url": "https://xmemo.dev/mcp",
      "bearerTokenEnvVar": "XMEMO_KEY",
      "headers": {
        "X-Memory-OS-Agent-ID": "kimi-code",
        "X-Memory-OS-Agent-Instance-ID": "${XMEMO_AGENT_INSTANCE_ID}"
      }
    }
  }
}
```

> ⚠️ **重要**：Kimi Code 通过 `bearerTokenEnvVar` 读取环境变量。确保 `XMEMO_KEY` 在启动 Kimi Code 的**同一环境**中已导出。推荐直接运行 `xmemo setup kimi-code`。

---

### Kiro

> 官方文档：[Kiro 接入指南](https://docs.xmemo.dev/docs/mcp/kiro)

配置文件：`~/.kiro/settings/mcp.json`

Kiro 默认使用原生 HTTP OAuth，配置不包含固定 Authorization，也不再启动 `mcp-remote`：

```bash
xmemo setup kiro
# 或选择 Key；启动 Kiro 的进程需要继承 XMEMO_KEY
xmemo setup kiro --auth key
```

OAuth 默认请求 `memory:read`、`memory:write` 和 `knowledge:read`。如需调整权限范围，可在 Kiro OAuth 配置中修改 `oauth.oauthScopes` 并重新授权。Key 模式使用 `Bearer ${XMEMO_KEY}`；Key 权限由服务端签发时确定。`xmemo login` 的 CLI 凭据不会自动导入 Kiro。

已有配置出现反复弹出授权页面、认证成功后仍超时，可先离线检查，再修复：

```bash
xmemo doctor --client kiro --json
xmemo doctor --client kiro --fix
# 明确保留 Key 认证时：
xmemo doctor --client kiro --fix --auth key
```

检查默认不修改文件；`--fix` 对识别出的旧代理或认证冲突先创建同目录备份，再替换 XMemo 连接，保留其他 MCP、Power 配置、审批和禁用设置。可用 `--config <path>` 指定配置。未知自定义命令、无效 JSON、非 HTTPS MCP 地址不会自动修复。

修复后重新加载 Kiro；OAuth 需要完成正常授权，Key 需要启动环境中的凭证。doctor 不读取 OAuth 缓存、不终止代理进程、不访问服务、不验证真实认证和刷新；旧代理仍运行时重新启动 Kiro。原来的 `${env:XMEMO_KEY}` 代理环境赋值可能成为字面文本，其固定 Authorization 又会覆盖 OAuth 令牌，造成重复认证。

---

### Claude Desktop

> 官方文档：[XMemo MCP 概览](https://docs.xmemo.dev/docs/mcp/overview)

配置文件：`%APPDATA%\Claude\claude_desktop_config.json` (Windows) 或 `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS)

```json
{
  "mcpServers": {
    "XMemo": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://xmemo.dev/mcp",
        "--header",
        "Authorization:Bearer ${XMEMO_KEY}",
        "--header",
        "X-Memory-OS-Agent-ID:claude-desktop",
        "--header",
        "X-Memory-OS-Agent-Instance-ID:${XMEMO_AGENT_INSTANCE_ID}"
      ],
      "env": {
        "XMEMO_AGENT_INSTANCE_ID": "xmemo-<由 xmemo setup 生成>"
      }
    }
  }
}
```

**推荐：不用 Key，直接添加自定义连接器。** 在 Claude 中打开 Customize › Connectors › Add custom connector，名称填 `XMemo`，URL 填 `https://xmemo.dev/mcp`，按提示完成 OAuth 授权即可（Claude 网页版与桌面版通用）。

如果坚持用上面的 `mcp-remote` 配置，请运行 `xmemo setup claude-desktop` 生成（会写入真实的实例 ID）。注意：Claude Desktop 不会展开 `env` 中的 `${env:...}`，写进去只会变成字面文本，所以 `env` 里不要放 `XMEMO_KEY`；`mcp-remote` 会从继承的环境中解析 `${XMEMO_KEY}`。从 Dock / 开始菜单启动的 Claude Desktop 读不到 shell profile 里的变量，需要让应用本身能看到 `XMEMO_KEY`。

---

### Cursor

> 官方文档：[Cursor 接入指南](https://docs.xmemo.dev/docs/mcp/cursor)

配置文件：`~/.cursor/mcp.json`

```json
{
  "mcpServers": {
    "XMemo": {
      "url": "https://xmemo.dev/mcp",
      "headers": {
        "Authorization": "Bearer ${env:XMEMO_KEY}",
        "X-Memory-OS-Agent-ID": "cursor",
        "X-Memory-OS-Agent-Instance-ID": "${XMEMO_AGENT_INSTANCE_ID}"
      }
    }
  }
}
```

Cursor 的 CLI 配置使用 `XMEMO_KEY` Bearer Token；只有 Cursor marketplace 插件是 OAuth-first，两者不要混用。推荐运行 `xmemo setup cursor` 生成配置。

---

### Copilot CLI

> 官方文档：[Copilot CLI 接入指南](https://docs.xmemo.dev/docs/mcp/copilot-cli)

Copilot CLI 默认使用本地代理模式（也支持通过 `xmemo setup copilot --auth oauth` 配置远程 OAuth 模式）：

```bash
# 1. 安装 XMemo CLI
npm install -g @xmemo/client

# 2. 登录并保存 token
xmemo login

# 3. 配置 Copilot CLI（默认本地代理；或传 --auth oauth 使用直连 OAuth）
xmemo setup copilot

# 4. 本地代理模式下启动代理（保持运行）
xmemo mcp proxy
```

---

### Gemini CLI

> 官方文档：[Gemini CLI 接入指南](https://docs.xmemo.dev/docs/mcp/gemini)

配置文件：`~/.gemini/settings.json`

```json
{
  "mcpServers": {
    "XMemo": {
      "httpUrl": "https://xmemo.dev/mcp",
      "headers": {
        "X-Memory-OS-Agent-ID": "gemini-cli",
        "X-Memory-OS-Agent-Instance-ID": "${XMEMO_AGENT_INSTANCE_ID}"
      }
    }
  }
}
```

Gemini CLI 使用 OAuth 认证，无需手动配置 token。

---

### Grok (xAI)

> 官方文档：[XMemo MCP 概览](https://docs.xmemo.dev/docs/mcp/overview)

配置文件：`~/.grok/config.toml`

```toml
[mcp_servers.XMemo]
url = "https://xmemo.dev/mcp"
bearer_token_env_var = "XMEMO_KEY"

[mcp_servers.XMemo.http_headers]
"X-Memory-OS-Agent-ID" = "${XMEMO_AGENT_ID}"
"X-Memory-OS-Agent-Instance-ID" = "${XMEMO_AGENT_INSTANCE_ID}"
```

---

### Antigravity / Antigravity 2.0

> 官方文档：[XMemo MCP 概览](https://docs.xmemo.dev/docs/mcp/overview)

配置文件：`~/.gemini/config/mcp_config.json`（Antigravity / Antigravity IDE / Antigravity 2.0 / Antigravity CLI）

```json
{
  "mcpServers": {
    "XMemo": {
      "serverUrl": "https://xmemo.dev/mcp",
      "headers": {
        "X-Memory-OS-Agent-ID": "antigravity",
        "X-Memory-OS-Agent-Instance-ID": "${XMEMO_AGENT_INSTANCE_ID}"
      }
    }
  }
}
```

Antigravity 支持 OAuth，推荐运行 `xmemo setup antigravity`（或 `xmemo setup antigravity2`），首次使用时会自动打开浏览器完成授权。

---

### Devin Desktop (formerly Windsurf) / Cline

> 官方文档：[Windsurf 接入指南](https://docs.xmemo.dev/docs/mcp/windsurf) · [MCP 概览](https://docs.xmemo.dev/docs/mcp/overview)

这些客户端使用 Bearer Token，但连接地址字段名不同：推荐直接运行 `xmemo setup windsurf`（或别名 `xmemo setup devin-desktop`）或 `xmemo setup cline` 生成对应配置。

**Devin Desktop / Windsurf**（`~/.codeium/windsurf/mcp_config.json`，使用 `serverUrl`）：

```json
{
  "mcpServers": {
    "XMemo": {
      "serverUrl": "https://xmemo.dev/mcp",
      "headers": {
        "Authorization": "Bearer ${env:XMEMO_KEY}",
        "X-Memory-OS-Agent-ID": "devin-desktop",
        "X-Memory-OS-Agent-Instance-ID": "${XMEMO_AGENT_INSTANCE_ID}"
      }
    }
  }
}
```

**Cline**（`cline_mcp_settings.json`，使用 `httpUrl`）：

```json
{
  "mcpServers": {
    "XMemo": {
      "httpUrl": "https://xmemo.dev/mcp",
      "headers": {
        "Authorization": "Bearer ${env:XMEMO_KEY}",
        "X-Memory-OS-Agent-ID": "cline",
        "X-Memory-OS-Agent-Instance-ID": "${XMEMO_AGENT_INSTANCE_ID}"
      }
    }
  }
}
```

### Trae / Trae Solo / Zed

> 官方文档：[XMemo MCP 概览](https://docs.xmemo.dev/docs/mcp/overview)

这些客户端由 CLI 配置为 `mcp-remote` + `XMEMO_KEY`，不要复制上面的直连 HTTP 示例。运行 `xmemo setup trae`、`xmemo setup trae-solo` 或 `xmemo setup zed`，并在启动客户端的同一环境中设置 `XMEMO_KEY`。

### Qwen

> 官方文档：[XMemo MCP 概览](https://docs.xmemo.dev/docs/mcp/overview)

Qwen 使用 MCP OAuth，无需在 MCP 配置中写入 `XMEMO_KEY`：

```json
{
  "mcpServers": {
    "XMemo": {
      "httpUrl": "https://xmemo.dev/mcp",
      "headers": {
        "X-Memory-OS-Agent-ID": "qwen",
        "X-Memory-OS-Agent-Instance-ID": "${XMEMO_AGENT_INSTANCE_ID}"
      }
    }
  }
}
```

首次连接时按客户端提示完成浏览器授权。

---

## 验证配置

配置完成后，向你的 AI 助手提问：

> "列出你可以使用的 XMemo 工具。"

如果 AI 能列出 `remember`、`recall`、`recall_context`、`add_expense` 等工具，说明配置成功。

或者运行 XMemo CLI 的连通性检查：

```bash
xmemo account status --verify
xmemo doctor
xmemo doctor --client codex --smoke   # Codex 专属配置冒烟检查
```

---

## 故障排查

| 问题 | 可能原因 | 解决方案 |
|------|----------|----------|
| "无法连接到 XMemo" | 网络、地址或客户端传输配置错误 | 运行 `xmemo doctor`，确认地址为 `https://xmemo.dev/mcp`，再检查客户端日志 |
| "401 Unauthorized" | Token 缺失、无效或过期 | 运行 `xmemo account status --verify`；按输出重新登录或更新 `XMEMO_KEY` |
| "403 Forbidden" | Token 有效，但缺少所需 scope 或当前资源不在授权范围 | 重新授权包含所需 scope 的正式凭据，并确认使用的是已授权的项目/团队范围；不要仅为绕过错误而扩大 scope |
| "OAuth 窗口未弹出" | 当前客户端不是 CLI 标记的 MCP OAuth 客户端，或客户端未重载配置 | 先运行 `xmemo mcp add <client-id> --write` 并重启客户端；对于 Bearer 客户端改为在同一启动环境设置 `XMEMO_KEY` |
| "工具未显示" | MCP 配置未加载、服务名重复或客户端缓存旧配置 | 检查生成配置中的 `XMemo`、重启/Reload MCP，再运行 `xmemo doctor` |
| `XMEMO_KEY` 未检测到 | 环境变量没有传给启动客户端的那个进程 | 在启动客户端的同一终端运行 `xmemo account status` 或 `xmemo account token status --verify`，设置变量后重新启动客户端；不要把 token 写入项目文件 |
| 召回结果为空 | 查询词、path、scope 或项目范围不匹配 | 先确认认证成功，再使用明确的查询词和正确的授权 scope；项目上下文必须传入准确的 `project_id`，不能只传项目名 |
| 项目范围错误 | 使用了错误的 scope、team 或 project ID | 使用当前账号已授权的精确 `project_id`；不要通过扩大范围来掩盖 ID 错误 |
| `XMEMO_AGENT_INSTANCE_ID` 每次变化 | 每次启动都重新生成实例 ID | 使用稳定的用户环境变量，或运行 `xmemo mcp add <client-id> --write` 让 CLI 保存用户级实例 ID；不要将其提交到 git |
| 出现重复记忆 | 同一事实被重复保存，或重复安装了 Native 与 MCP 两个集成 | 保存前先 `recall`；OpenClaw/Hermes 使用 Native 集成时不要再安装同一能力的 MCP fallback，除非明确需要 |
| forget/delete 不生效 | 误用了不存在的 `delete` 工具、目标不是精确 ID，或客户端没有刷新 | MCP 使用 `forget` 并传入 `current` 或精确 memory ID；删除后刷新并用 `recall` 验证，必要时用 `restore_memory` 恢复可恢复删除 |
| "代理连接失败" | Copilot CLI 本地代理未运行 | 保持 `xmemo mcp proxy` 运行，并检查代理端口配置 |

---

## 进阶用法

### 使用 XMemo CLI 自动配置

```bash
# 安装 CLI
npm install -g @xmemo/client

# 登录（OAuth 或 device-login）
xmemo login

# 一键配置所有检测到的客户端
xmemo setup --all --write

# 或单独配置某个客户端
xmemo setup codex
xmemo setup cursor
xmemo setup grok
```

### 行为配置（AI 记忆策略）

`xmemo setup <client>` 默认会安装一个行为配置文件，指导 AI 在以下时机使用 XMemo：

1. **任务开始时**：自动搜索/召回相关项目记忆
2. **关键决策后**：保存高信号决策和修复
3. **从不存储**：密钥、token、PII 等敏感信息

你可以查看当前行为配置：

```bash
xmemo mcp profile codex
```

---

*配置遇到问题？参考官方 [故障排查指南](https://docs.xmemo.dev/docs/troubleshooting)，或提交 Issue 到 [GitHub](https://github.com/yonro/memory-os-cli/issues) 或联系 support@xmemo.dev*
