# Security Policy

XMemo CLI is designed to minimize local secret exposure.

## Defaults

- No telemetry or analytics are collected.
- Token values are never printed by CLI commands.
- Generated MCP config references `XMEMO_KEY` instead of embedding a token value.
- Agent instance IDs are non-secret and stored in user-scoped config outside git.
- Interactive `xmemo login` asks before unencrypted token storage; non-interactive
  writes require explicit `--allow-plaintext`.
- Local `xmemo mcp proxy` binds exclusively to loopback addresses, rejects DNS-rebinding `Host` headers and browser cross-origin requests (`Origin` / `Referer` / `Sec-Fetch-Site`), and supports optional Bearer authentication via `XMEMO_PROXY_TOKEN` or `--require-proxy-token`.
- Configuration updates use atomic same-directory temp-file + rename writes while preserving symlinked dotfile targets.
- Node.js `>=22.22.0` is the supported security baseline for production releases.
- npm publish is constrained by the package `files` whitelist and verified in CI before tarball publication.

## Reporting vulnerabilities

Report security issues privately via [GitHub Private Vulnerability Reporting](https://github.com/yonro/memory-os-cli/security/advisories/new) or by emailing `support@xmemo.dev`. Do not open a public
issue for secrets, token handling bugs, authentication bypasses, or sensitive
deployment details.

## Secret handling rules

Do not include real tokens in:

- Git commits
- GitHub Issues or Discussions
- npm package contents
- MCP config files
- logs
- screenshots
- chat transcripts

Use the XMemo website or enterprise console to create, rotate, and revoke
tokens.
