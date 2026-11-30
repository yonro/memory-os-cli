# XMemo Skill Troubleshooting

Run these checks in order. Report the first failing check, the command that
produced it, and the next concrete repair command.

## 1. Skill Script availability

Check that the script runs successfully:

```text
node scripts/xmemo-skill.mjs doctor
```

## 2. Authentication Status

Check whether a credential is stored without exposing the token value:

```text
node scripts/xmemo-skill.mjs auth status
# equivalent discovery-compatible alias
node scripts/xmemo-skill.mjs auth-status
```

If the credential is missing, start device login or add a token directly:

```text
node scripts/xmemo-skill.mjs login --allow-plaintext
# or
printf '%s' "$XMEMO_KEY" | node scripts/xmemo-skill.mjs auth add --from-stdin --allow-plaintext
```

PowerShell token-add equivalent:

```powershell
$env:XMEMO_KEY | node scripts/xmemo-skill.mjs auth add --from-stdin --allow-plaintext
```

`XMEMO_KEY` remains the preferred credential source and is never copied to the
local credential file. The commands above include `--allow-plaintext` because
device login and `auth add` must retain a token for later standalone commands.
Standard input for `auth add --from-stdin` is bounded to a maximum of 64 KiB.
The flag explicitly permits unencrypted storage in the current user's XMemo
directory; the script prints the exact path and a warning before writing it.

Formal login is recommended. If and only if a human is unavailable or has
explicitly declined registration for now, create a limited temporary sandbox:

```text
node scripts/xmemo-skill.mjs register --reason unattended --allow-plaintext
```

Temporary credentials work only for `remember`, `recall`, and `search`. Give
the displayed bind URL to the user, then use `auth claim-confirm` after their
claim to receive the formal credential. The script displays the current
temporary item and time limits immediately after registration. The current
policy is 100 items, 14 days without successful memory activity, and 30 days
maximum from registration. Do not share the bind URL publicly. If the user
rejects a pending bind, run `node scripts/xmemo-skill.mjs auth claim-deny` to
reject it server-side and clear the local pending confirmation value.

New users can use an XMemo account at `https://xmemo.dev`
before approving the device-login code. The browser page must show the same
one-time code printed by the Skill script.

Do not paste the token into chat, logs, or project files.

## 3. Token verification

Verify the stored credential against the hosted endpoint:

```text
node scripts/xmemo-skill.mjs auth status --verify
node scripts/xmemo-skill.mjs auth-status --verify
```

If verification fails:

- The token may be expired or revoked by the service. Formal tokens can expire or be revoked remotely, and the local credential file stores no access-token expiry information (the `expires_in` value parsed during device login applies strictly to the device-code authorization window).
- When a credential expires or is revoked, normal commands fail with exit code 2, an `Invalid or expired token` error (or HTTP 401), and a `Credential source: ...` hint on stderr.
- Fix: run `node scripts/xmemo-skill.mjs login --allow-plaintext` to log in again, or refresh `XMEMO_KEY` if using environment credentials. Verify access with `node scripts/xmemo-skill.mjs auth status --verify`.
- A proxy or firewall may block HTTPS traffic to `xmemo.dev`.

For Knowledge access, a successful token verification is necessary but not
sufficient. Run `auth status --verify` and confirm that the reported scopes
include `knowledge:read` (or an explicitly supported wildcard). Enabling the
server feature does not expand an already-issued token. Reissue or reauthorize
the formal credential when the scope is absent; update the external
`XMEMO_KEY` secret when it is environment-managed, or run a new formal `login`
for a file-backed credential. Temporary credentials cannot be upgraded in
place and never support `recall-context`.

## 4. Network and service

Check the hosted service and current credential together:

```text
node scripts/xmemo-skill.mjs doctor
```

When a credential is available, `doctor` sends it so the service can report
authentication validity. To check service health without any Authorization
header, run:

```text
node scripts/xmemo-skill.mjs doctor --anonymous
```

If this fails:

- Confirm the machine can reach `https://xmemo.dev`.
- Check DNS, VPN, or corporate proxy settings.
- Try an explicit base URL: `node scripts/xmemo-skill.mjs doctor --base-url https://xmemo.dev`.
- Increase the per-request timeout only when the service is known to be slow:
  `node scripts/xmemo-skill.mjs doctor --timeout-ms 60000`.
- Custom service origins must use HTTPS (plain HTTP is accepted only for
  localhost/loopback development). Since Skill `1.1.51+`, credential-bearing
  requests to any non-default origin are blocked unless the operator sets
  `XMEMO_TRUSTED_ORIGIN` to the exact destination origin (e.g.,
  `XMEMO_TRUSTED_ORIGIN=https://xmemo.internal.example`). Managed secret stores
  (`openclaw-secret`, `muse-vault`) remain strictly bound to `https://xmemo.dev`.

## 5. Common errors

| Symptom | Likely cause | Repair |
|---------|--------------|--------|
| `No XMemo credential found` | Not logged in | Set `XMEMO_KEY`, or run `node scripts/xmemo-skill.mjs login --allow-plaintext` |
| `Refusing unencrypted credential storage` | Missing explicit consent | Prefer `XMEMO_KEY`, or rerun the credential-writing command with `--allow-plaintext` |
| `Authentication failed (HTTP 401)` / `Invalid or expired token` (exit 2) | Formal token expired or revoked (local credential file stores no token expiry) | Run `node scripts/xmemo-skill.mjs login --allow-plaintext` (or refresh `XMEMO_KEY`); verify with `auth status --verify` |
| `Refusing to send XMemo credentials to untrusted origin` / custom `--base-url` blocked | Custom origin is not authorized by `XMEMO_TRUSTED_ORIGIN` (`1.1.51+` origin guard), or a managed secret store is active | Verify the deployment URL with the operator, then set `XMEMO_TRUSTED_ORIGIN` to the exact HTTPS origin (`https://host[:port]`), or omit `--base-url` to use `https://xmemo.dev` |
| `inventory_capacity_exceeded` (HTTP 409 or device login refusal, exit 1) | Active agent connection slots or account inventory capacity reached its plan limit | Run `auth status --verify` to inspect `Connections: <used>/<limit>`, then disconnect unused agent connections or upgrade your plan at `https://xmemo.dev/me` |
| `usage_capacity_exceeded` (HTTP 429, exit 1) or commercial plan/BYODB refusal (`usage_feature_denied`, `byodb_plan_required_for_write`, HTTP 403, exit 1) | Account quota exhausted or plan entitlement required (distinct from an expired token) | Do not repeatedly re-login; review plan quota, entitlements, or BYODB status at `https://xmemo.dev/me` |
| `usage_rate_exceeded` (HTTP 429, exit 3) or `inventory_authority_incomplete` / `inventory_census_incomplete` (HTTP 409, exit 3) | Transient rate limit or temporary inventory readiness check | Wait for `retry_after_seconds` (if reported) and retry with backoff |
| Restart command is missing from `agent-discovery` operations | That list covers only the generic `/v1/skill/operations` dispatcher; restart continuity uses dedicated protected routes | Use the bundled Skill command with a formal credential; do not infer access from discovery alone or test by creating a real snapshot |
| `Restart snapshot not found` | The requested ID/session is unavailable in the current scope | Omit the selector to restore the latest accessible snapshot, or run `restart-snapshot` first |
| Restart command reports temporary access | Temporary sandboxes expose only memory save/recall/search | Complete formal account claim/login, then retry |
| `Remote XMemo server is not reachable` | Network or service outage | Check network/VPN/proxy |
| `XMemo base URL must use HTTPS` | Insecure non-loopback service URL | Use HTTPS, or localhost HTTP only for local development |
| `Request timed out` | Service/network exceeded the request deadline | Retry after checking service health, or set a bounded `--timeout-ms` |
| `Unknown option` | Unsupported or misspelled command parameter | Run the command with `--help`; do not pass tokens as flags |
| `--metadata must be a JSON object` | Metadata is invalid JSON, an array, or a scalar | Pass one JSON object, for example `'{"source":"review"}'` |
| `--explain must be true or false` | A boolean parameter used another spelling | Pass the literal `true` or `false` |
| `Method not found` | Server does not expose the requested operation | Server-side capability gap |
| `Knowledge requested but unavailable` | Knowledge runtime is disabled, the credential lacks `knowledge:read`, or the current owner/scope is unsupported | Check `auth status --verify`, reauthorize the formal credential if the scope is missing, then retry `recall-context --include_knowledge true`; do not attempt unauthorized scope expansion or inspect another owner |
| `read` after `update` appears to lack `Content:` header in piped shells or shows stale text | Non-TTY stdout defaults to `--json` (`content` field in JSON rather than `Content:` terminal header), or brief read-after-write propagation lag | Pass `--terminal` to force human `Content:` formatting in non-TTY subshells, or inspect `.content` in `--json` output and retry `read --id <id>` once if needed |

## Security reminders

- Never commit the local credential file or any file containing a token.
- Never pass `--token`, `--api-key`, `--bearer`, or `--xmemo-key` to the Skill script.
- Prefer `login` for interactive authentication.
- Prefer `XMEMO_KEY` or a managed secret store over plaintext file storage.
- `auth status` reports the credential source but never prints a token prefix.
- `logout` leaves externally managed `XMEMO_KEY` unchanged by default. Unset the
  variable to stop using it; pass `--revoke-environment-token` only when remote
  revocation is explicitly intended.
- `--allow-plaintext` means the local token is unencrypted and may be read by
  processes running as the same operating-system user.
- Treat `X-Memory-OS-Agent-ID` as an attribution signal, not authorization proof.
