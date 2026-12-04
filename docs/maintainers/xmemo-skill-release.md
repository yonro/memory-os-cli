# XMemo Skill Release & Maintainer Workflow

This document contains internal maintainer procedures for testing and releasing the `skills/xmemo` package. These instructions are intentionally decoupled from the published skill payload to ensure the skill directory only contains consumer assets.

---

## Release Ordering: Skill First, CLI Second (发布顺序约束)

When introducing updates that touch both the standalone skill (`skills/xmemo`) and the CLI (`@xmemo/client`), maintainers **must strictly follow the release sequence: Skill First, CLI Second** (先发 Skill，再发 CLI；严禁颠倒).

### Why the Sequence Matters
1. **SRI Integrity Pinning**: The CLI (`src/core/pins.js`) locks the exact standalone `@xmemo/skill` version (`PINNED_SKILL_VERSION`) along with its Subresource Integrity SHA-512 hash (`PINNED_SKILL_INTEGRITY`). This hash can only be authoritatively verified against the npm registry (`npm view @xmemo/skill@<version> dist.integrity`) and tarball after the skill has been published.
2. **Release Gate Enforcement**: The CLI release check script (`scripts/check-release-version.mjs`) includes a mandatory release gate. In CLI release mode (`--channel cli --tag cli-v*`), it inspects the git repository's `skill-v*` tags. If `PINNED_SKILL_VERSION` is older than the latest `skill-v` tag in git, or if git tags cannot be resolved, the CLI release gate aborts with exit code 1.
3. **OpenClaw Skill Synchronization**: `PINNED_OPENCLAW_SKILL_VERSION` must match `PINNED_SKILL_VERSION` byte-for-byte to prevent divergence across agent installers.

### Canonical Release Workflow
```
[1. Release Skill]
  PR on feat branch -> CI green -> merge to main
  -> tag skill-v<version> on main -> GitHub Release (with --latest)
  -> GitHub Actions publishes @xmemo/skill to npm, updates xmemo.dev, publishes to SkillHub
  -> GitHub Actions submits the same archive to ClawHub when enabled
        │
        ▼
[2. Update CLI Pins]
  Checkout new branch -> verify npm dist.integrity and tarball SHA-512
  -> update PINNED_SKILL_VERSION, PINNED_OPENCLAW_SKILL_VERSION, and PINNED_SKILL_INTEGRITY in src/core/pins.js
  -> update tests, docs, and changelog
  -> run npm test, npm run lint, node scripts/verify-release-packaging.mjs
        │
        ▼
[3. Release CLI]
  PR on feat branch -> CI green -> merge to main
  -> tag cli-v<version> on main -> GitHub Actions release.yml
  -> check-release-version verifies PINNED_SKILL_VERSION >= latest skill-v tag
  -> npm publish via OIDC provenance -> GitHub Release (with --latest=false)
```

---

## 1. Pre-Release Smoke Testing

Before releasing or publishing changes to the XMemo skill, run the automated smoke test script to verify end-to-end command execution, exit code normalization, and `--json` envelope compliance against live or mock endpoints:

```bash
# Run read-only verification against default or target base URL
node scripts/xmemo-skill-smoke-test.mjs --base-url https://xmemo.dev

# Machine-readable output in CI pipelines
node scripts/xmemo-skill-smoke-test.mjs --json

# Execute write-side commands against disposable test accounts or local mocks
XMEMO_TRUSTED_ORIGIN=http://127.0.0.1:8080 node scripts/xmemo-skill-smoke-test.mjs --execute-writes --base-url http://127.0.0.1:8080
```

### Safety & Write Gating
- **Read-Only Commands (Always Executed)**:
  `overview`, `activity`, `stats`, `ledger-list`, `ledger-summary`, `todo-list`, `search`, `recall`, `recall-context`, `read`, `restore-state`, `doctor --anonymous`, `auth status`, `--version`, `--help`.
- **Write Commands (Explicitly Gated)**:
  `remember`, `update`, `forget`, `todo-add`, `todo-done`, `expense-add`, `save-state`, `restart-snapshot`, `restart-restore`.
  Write commands are skipped by default with status `skipped`. They only execute when the `--execute-writes` CLI flag is explicitly passed, protecting production accounts from data pollution or unwanted modifications during smoke testing.

### Validation Semantics
- **Exit Codes**: Asserts that successful commands exit with code 0 (or expected exit code).
- **JSON Envelopes**: Verifies that commands invoked with `--json` produce valid JSON output containing required envelope keys (`ok: true`, or `status`, `context_text`, and structured `error.code` string on failure).
- **Fail-Fast & Failure Inventory**: If any command unexpectedly fails or produces an invalid envelope, the runner terminates with exit code 1 and prints a detailed checklist of failed commands, their exit codes, and error descriptions (or a `{ "ok": false, "failures": [...] }` envelope in JSON mode).

### CLI Options

| Option | Default | Description |
|---|---|---|
| `--base-url <url>` | `https://xmemo.dev` | XMemo backend service URL |
| `--timeout-ms <ms>` | `30000` | Request timeout per command in milliseconds |
| `--execute-writes` | `false` | Enable write command execution (otherwise skipped) |
| `--token <token>` | (env / stored) | Auth token for skill execution (`XMEMO_KEY` fallback) |
| `--script-path <path>` | `skills/xmemo/scripts/xmemo-skill.mjs` | Path to `xmemo-skill.mjs` |
| `--json` | `false` | Output structured JSON summary |
| `--verbose` | `false` | Print detailed sub-process stdout/stderr |
| `--help` | `false` | Display command help and exit |

---

## 2. Creating the GitHub Release

After the skill release PR is merged into `main`, create the corresponding GitHub Release to trigger asset packaging (`.github/workflows/release-xmemo-skill.yml`):

```bash
gh release create skill-v<version> \
  --title "XMemo Skill v<version>" \
  --latest \
  --generate-notes
```

### Critical: Explicit `--latest`
Always include `--latest` when creating a Skill release.

**Why this matters**:
The XMemo backend server (`memory-os`) falls back to downloading the skill archive directly from:
`https://github.com/yonro/memory-os-cli/releases/latest/download/xmemo-skill.tar.gz`
whenever the internal skill package cache is empty or cold (`routes/skill_package.py`). The GitHub `Latest` release pointer must strictly belong to the newest Skill release (`skill-v*`).

In contrast, CLI releases (`.github/workflows/release.yml`) are explicitly configured with `--latest=false` so they never hijack the `Latest` release pointer.

---

## 3. Publishing to ClawHub

The Skill release workflow's ClawHub job uses the same GitHub Release archive
as the other channels. To enable submissions, configure an Actions environment
named `clawhub` with required reviewers and add its `CLAWHUB_TOKEN` secret
with permission to publish under `xmemo`. Set the repository variable
`XMEMO_SKILL_CLAWHUB_PUBLISH=true` after the ClawHub release hold is lifted.

The job checks owner-visible publication status before uploading. If the exact
version already exists, it verifies that submission. A successful job requires
the exact public latest version, a fresh clean platform moderation verdict and
matching file hashes. Version-level scanner results may be reported separately
as warnings. `PUBLISHED_PENDING` means to verify the existing submission again.
When resuming an approved release, dispatch the existing
`release-xmemo-skill.yml` workflow with its `release_tag`.

### Manual fallback

When publishing updates for `skills/xmemo` to ClawHub:

1. **Explicit Publisher Handle & LF-Clean Tree Requirement**:
   The ClawHub upload must come from an LF tree, not a Windows working copy with `core.autocrlf=true` (versions 1.1.24–1.1.26 on ClawHub were CRLF because they were uploaded from Windows working trees). ClawHub preserves raw byte content and file line endings, which alters sha256 checksums and unnecessarily increases file sizes against the 12 KiB cap.
   
   To ensure LF line endings:
   - Extract the GitHub Release archive `xmemo-skill.tar.gz` (built on Ubuntu Linux with strict LF line endings) into an empty temporary directory.
     *Note*: The release archive packages the skill directly at its root (`SKILL.md`, `scripts/`, `references/`). Do not append `/skills/xmemo` to the extraction path.
     ```bash
     # POSIX:
     TMPDIR="/tmp/clawhub-skill-v<version>"
     mkdir -p "$TMPDIR"
     tar -xzf xmemo-skill.tar.gz -C "$TMPDIR"

     # Windows (PowerShell using bundled bsdtar):
     # $TMPDIR = "$env:TEMP/clawhub-skill-v<version>"
     # New-Item -ItemType Directory -Force -Path $TMPDIR
     # tar -xzf xmemo-skill.tar.gz -C $TMPDIR
     ```
   - Pre-publish integrity and LF check:
     Verify that key files exist directly at the extraction root and contain no CR (`\r`) bytes:
     ```bash
     # POSIX:
     test -f "$TMPDIR/SKILL.md" && test -f "$TMPDIR/scripts/xmemo-skill.mjs"
     grep -q $'\r' "$TMPDIR/SKILL.md" "$TMPDIR/scripts/xmemo-skill.mjs" && echo "CR detected!" || echo "Clean LF"

     # Windows (PowerShell):
     # Test-Path "$TMPDIR/SKILL.md", "$TMPDIR/scripts/xmemo-skill.mjs"
     # if ((Get-Content -Raw "$TMPDIR/SKILL.md") -match "`r") { Write-Error "CR detected!" } else { "Clean LF" }
     ```
   - Publish from the extracted root directory, passing `--owner xmemo`:
     ```bash
     clawhub publish "$TMPDIR" --owner xmemo --version <semver> --slug xmemo --name "XMemo Memory"
     ```
   - Verify post-upload file sha256 checksums:
     Compare the sha256 checksums reported by ClawHub with the extracted LF files:
     ```bash
     clawhub inspect xmemo --version <semver> --files
     # Compare with local sha256 hashes from the extraction directory:
     (cd "$TMPDIR" && sha256sum SKILL.md scripts/xmemo-skill.mjs references/*.md)
     # Windows (PowerShell):
     # Get-FileHash "$TMPDIR/SKILL.md", "$TMPDIR/scripts/xmemo-skill.mjs" -Algorithm SHA256
     ```
2. **Pre-Publish Namespace Assertion**:
   Before executing the publish command, verify that the active token belongs to or is authorized by the `@xmemo` organization. Do not rely solely on `clawhub whoami` returning success:
   - Verify `clawhub whoami` identity.
   - Assert that the effective publishing namespace matches `ownerHandle=xmemo`.
   - Ensure the token is not a personal account token without `@xmemo` publisher permissions to prevent publishing accidental duplicate skills under personal namespaces.
3. **Dry-Run Validation**:
   Always dry-run the publish command first from the extraction root directory to inspect the payload file list:
   ```bash
   clawhub publish "$TMPDIR" --dry-run
   ```
   Ensure no test files or repository-level maintenance scripts are bundled.
4. **Post-Publish Verification**:
   Query the public API to verify the release without ambiguity:
   ```bash
   curl -s "https://clawhub.ai/api/skill?slug=xmemo"
   ```
   Ensure the response returns HTTP 200 with `latestVersion.version` matching the release version and `owner.handle` equals `"xmemo"`. If the endpoint returns HTTP 409 (`AMBIGUOUS_SKILL_SLUG`), verify whether duplicate slugs exist across publishers.

---

## 4. skills.sh

The skill is listed on [skills.sh](https://skills.sh/yonro/memory-os-cli/xmemo-memory) under the identifier `yonro/memory-os-cli --skill xmemo-memory`.

### Listing & Ingestion Mechanics
- **No Upload Step**: `skills.sh` has no upload or publish step. It lists the skill automatically from install telemetry of the `skills` CLI.
- **Direct `main` Branch Ingestion**: The `skills` CLI always installs `skills/xmemo` directly from the `main` branch, so it already serves the new version once the release PR is merged into `main`.
- **Branch Hygiene Requirement**: `main` must strictly only receive reviewed and approved `skills/xmemo` changes. Anything merged to `main` is visible to `skills.sh` users immediately before the next release.

### Per-Release Verification Procedure
After creating the GitHub Release, verify the `skills.sh` install:

1. **Test Installation (Telemetry Disabled)**:
   In an empty temporary directory with `DISABLE_TELEMETRY=1` (to avoid adding test executions to the install count), run:
   ```bash
   # POSIX:
   TMPDIR="$(mktemp -d)" && cd "$TMPDIR"
   DISABLE_TELEMETRY=1 npx -y skills add yonro/memory-os-cli --skill xmemo-memory -a claude-code -y

   # Windows (PowerShell):
   # $TMPDIR = Join-Path $env:TEMP ([System.Guid]::NewGuid().ToString())
   # New-Item -ItemType Directory -Force -Path $TMPDIR | Out-Null; Push-Location $TMPDIR
   # $env:DISABLE_TELEMETRY = "1"
   # npx -y skills add yonro/memory-os-cli --skill xmemo-memory -a claude-code -y
   ```

2. **Verify Installed Content**:
   In the installed directory (e.g., `.claude/skills/xmemo-memory`):
   - Check `node scripts/xmemo-skill.mjs --version` equals the release version.
   - Check no CR (`\r`) bytes exist in any installed file (clean LF line endings).
   - Check every file SHA256 checksum equals the corresponding file in the GitHub Release `xmemo-skill.tar.gz`.

3. **Record Security Audits**:
   Inspect the security pages on `skills.sh`:
   `https://skills.sh/yonro/memory-os-cli/xmemo-memory`
   Record the Gen Agent Trust Hub, Socket, and Snyk audit results in the release closeout report.

---

## 5. Publishing to skillhub.cn

The skill is published to [skillhub.cn](https://skillhub.cn) via the dedicated GitHub Actions workflow `.github/workflows/publish-skillhub.yml`.

### Workflow Mechanics
- **Automated Trigger**: Runs automatically upon successful completion of the `release`-triggered "Package XMemo Skill release assets" workflow for `skill-v*` release tags.
- **Manual Trigger / Recovery**: When recovering or testing manually, dispatch `publish-skillhub.yml` directly via `workflow_dispatch` with an explicit `release_tag` (e.g., `skill-v1.1.54`) and an optional `dry_run` flag (defaults to `true`).
- **Environment Gate & Installer Verification**: Runs under the protected `skillhub` GitHub Actions environment and verifies the `skillhub` CLI installer script against `vars.SKILLHUB_INSTALLER_SHA256` before execution.
- **Archive Ingestion & Metadata Injection**: Downloads the verified `xmemo-skill.tar.gz` from the GitHub Release, inspects archive entries before extraction, extracts the files, and dynamically injects platform-specific frontmatter fields into `SKILL.md` (`slug: xmemo`, `displayName: XMemo Memory`, `version: <semver>`, `summary: <description>`, `license: MIT`, `iconUrl: https://xmemo.dev/xmemo-claude-connector-icon.png`).
- **Repository Cleanliness**: The repository's canonical `skills/xmemo/SKILL.md` is never modified; frontmatter additions are applied exclusively to the extracted copy uploaded to skillhub.cn.
- **Safety Assertions**: The workflow verifies 0 CR bytes across the payload and asserts that only `SKILL.md` differs from the GitHub Release archive.

### One-Time Repository Setup
To enable real publishing to skillhub.cn:
1. **Environment `skillhub` & Secret `SKILLHUB_KEY`**: Configure a protected `skillhub` GitHub Actions environment and store the skillhub API key in `SKILLHUB_KEY`.
2. **Variable `SKILLHUB_INSTALLER_SHA256`**: Set the 64-character lowercase hex SHA-256 digest of `https://skillhub.cn/install/install.sh` so the workflow verifies the installer before running it.
3. **Variable `XMEMO_SKILL_SKILLHUB_PUBLISH`**: Set `XMEMO_SKILL_SKILLHUB_PUBLISH=true` to enable live publication. When unset or not `'true'`, the workflow executes in dry-run mode and logs a notice.

---

## 6. How to Add a Command

The XMemo skill uses a modular architecture separating command-line dispatch from domain implementations. To introduce a new CLI command or subcommand, update the three canonical integration points:

### Step 1: Implement the Command Handler (`scripts/commands/`)
- Add or extend an existing domain module in `skills/xmemo/scripts/commands/` (e.g., `memory.mjs`, `ledger.mjs`, `account.mjs`, `auth-login.mjs`, `auth-manage.mjs`, or `ops.mjs`).
- Export an async function conforming to the standard handler signature:
  ```javascript
  export async function handleMyCommand(ctx) {
    // ctx contains: { command, subcommand, positionals, options, flags, credential, token }
  }
  ```
- Treat `ctx` as read-only.
- Use helpers from `lib/core.mjs`, `lib/api.mjs`, and `lib/auth-state.mjs` for network calls and output formatting.
- Preserve standard CLI exit conventions using `process.exit(EXIT_CODE.OK)` or normalized error exit codes.
- Ensure the module file size remains strictly under 12KB (12,288 bytes) and introduces no circular dependencies.

### Step 2: Register Dispatch in `scripts/xmemo-skill.mjs`
- Import the new handler into `skills/xmemo/scripts/xmemo-skill.mjs`.
- Register the dispatch condition in `main()`, respecting the established precedence sequence:
  1. **Pre-credential commands**: e.g., `login`, `register`, `logout`, `auth status`.
  2. **Anonymous / diagnostic bypasses**: e.g., `doctor --anonymous`.
  3. **Credential assertion**: unauthenticated invocations exit with `EXIT_CODE.AUTH_REQUIRED`.
  4. **Temporary / ephemeral token diversion**: route restricted operations if running under a temporary token.
  5. **Authenticated domain dispatch**: route the command/subcommand to your handler.
- Perform any command name canonicalization (e.g., `cmd === 'save-state' || cmd === 'state-save'`) at the dispatch layer before calling the handler.

### Step 3: Register Usage & Help in `scripts/lib/help.mjs`
- Add the command entry to `COMMAND_USAGE_REGISTRY` in `skills/xmemo/scripts/lib/help.mjs`:
  - Define `usage`: CLI syntax string (e.g., `xmemo-skill.mjs my-command <arg> [options]`).
  - Define `description`: concise explanation of command purpose.
  - Define `category`: grouping key (e.g., `memory`, `ledger`, `account`, `auth`, `ops`).
- If the command accepts recognized flags or options, declare them in `COMMAND_FLAGS` within `skills/xmemo/scripts/lib/core.mjs` to ensure argument parsing and validation recognize them properly.

### Verification Checklist
After adding a command, verify the full test and packaging suite:
```bash
npm run lint
node --test test/xmemo-skill-snapshot.test.js
npm test
node scripts/verify-release-packaging.mjs
```

---

## 7. Standalone `@xmemo/skill` npm Package

The `@xmemo/skill` package provides a standalone, zero-dependency npm distribution of the XMemo agent skill. It decouples skill distribution from the CLI (`@xmemo/client`) releases and provides independent npm registry verification with Sigstore provenance.

### Local Package Builder

To build the standalone package artifact locally from `skills/xmemo`:

```bash
node scripts/build-skill-npm-package.mjs --out <output_directory>
```

The build script enforces release packaging invariants:
1. **Empty Output Directory**: Refuses to overwrite non-empty directories.
2. **Version Derivation**: Derives package version strictly from `SKILL_VERSION` in `skills/xmemo/scripts/xmemo-skill.mjs`.
3. **C3 & Symlink Invariants**: Recursively checks for symlinks and sensitive naming patterns (`.env*`, `*secret*`, `*token*`, `*key*`, `*credential*`), rejecting offending files immediately.
4. **Sorted Manifest Match**: Asserts that staged skill files in `<out>/skill/` match `skills/xmemo/` byte-for-byte.
5. **Standalone Installer**: Copies `packages/skill-installer/install.mjs` to `<out>/bin/install.mjs` with executable permissions.

To preview tarball contents:
```bash
cd <output_directory>
npm pack --dry-run
```

### Automated Release Workflow (`release-xmemo-skill.yml`)

The Skill release workflow contains a dedicated `npm` job that runs after archive packaging:
- Verifies the built package version exactly matches the `skill-v<version>` release tag.
- Checks if the target version is already published on npm (idempotent rerun).
- Publishes with `--access public --provenance` from the built directory.

### Publish Gating (`vars.XMEMO_SKILL_NPM_PUBLISH`)

Real publishing to npm is **gated off** by default:
- The publish step checks `vars.XMEMO_SKILL_NPM_PUBLISH == 'true'`.
- If the repository variable is not set or not `'true'`, the workflow logs a notice and skips publishing without error.

### Trusted Publishing (OIDC) & Release Configuration

The `@xmemo/skill` package uses **npm Trusted Publishing** (OIDC) instead of static tokens:
1. **Bootstrap Complete**: Initial package bootstrap (`@xmemo/skill@1.1.25`) was published to npm by the organization owner.
2. **Trusted Publisher Configured**: An npm Trusted Publisher is configured on `npmjs.com` for `@xmemo/skill`:
   - Provider: GitHub Actions
   - Repository: `yonro/memory-os-cli`
   - Workflow: `.github/workflows/release-xmemo-skill.yml`
   - Environment: `npm`
   - Permissions: `npm publish` and `npm stage publish`
3. **No `NPM_TOKEN` Secret**: Publishing uses short-lived GitHub Actions OIDC identity tokens exchanged directly with npm (`permissions: id-token: write`). Static `NPM_TOKEN` is no longer used across this repository (both `@xmemo/skill` and `@xmemo/client` CLI releases use OIDC trusted publishing).
4. **Publish Gating**: Repository variable `XMEMO_SKILL_NPM_PUBLISH=true` is set, enabling automated publishing on GitHub Release tags matching `skill-v*`.
5. **CLI Requirement**: Trusted publishing requires npm CLI `>= 11.5.1`. The workflow explicitly installs a pinned `npm@11.6.4` before publishing.

### CLI (`@xmemo/client`) Trusted Publishing

The CLI package `@xmemo/client` also publishes to npm via GitHub Actions OIDC trusted publishing (`.github/workflows/release.yml`):
- **Automated Publishing**: Triggered on `cli-v*.*.*` tags. Runs in environment `npm` with `permissions: id-token: write` and installs pinned `npm@11.6.4`. Zero static tokens or secrets are used.
- **Manual Recovery Workflow (`.github/workflows/publish.yml`)**: Converted to OIDC trusted publishing without `NPM_TOKEN`. Note that manual recovery publishing requires its own dedicated Trusted Publisher entry configured on `npmjs.com` (`@xmemo/client`: workflow `publish.yml`, environment `npm`) before it can publish; until configured, manual recovery runs fail with an npm authentication error by design.
- **Secret Decommission**: The legacy `NPM_TOKEN` repository secret is deprecated and is no longer referenced by any workflow in this repository.

### Verifying Published Provenance

After publication, npm records a Sigstore-signed attestation linking the published artifact directly to the GitHub Actions workflow run in this repository:
- **Registry Inspection**:
  ```bash
  npm view @xmemo/skill@<version> version
  npm view @xmemo/skill@<version> dist.attestations
  ```
- **Attestation Signatures**:
  ```bash
  npm audit signatures
  ```
- **Web UI**: View the verified provenance badge on `https://www.npmjs.com/package/@xmemo/skill`.

### CLI Delegation (`xmemo skill install`)

The CLI command `xmemo skill install` delegates installation to the `@xmemo/skill` npm package via `npm exec --yes --package @xmemo/skill@<spec> -- xmemo-skill install ...` (`latest` or validated `--version <semver>`). In air-gapped or offline environments, `--from <dir|tgz>` allows installing from a locally built package directory or an `npm pack` tarball with zero network access and no token transmission.

---

## 8. Standalone HTTPS Skill Installers (`install.sh` & `install.ps1`)

The standalone installer scripts are hosted at `https://xmemo.dev/skill/install` (served from `skills/install.sh`) and `https://xmemo.dev/skill/install.ps1` (served from `skills/install.ps1`). They allow installing the verified XMemo skill on systems with only `curl` and `tar` (or PowerShell and `tar.exe`), requiring no Node.js package manager beforehand.

### Storage & Repository Boundaries
- **Outside Published Skill Root**: The installer scripts reside in `skills/` at the repository root and are strictly excluded from `skills/xmemo/` (the published skill payload). This prevents recursive packaging and ensures consumer archives only include skill execution code.
- **POSIX sh Compliance**: `skills/install.sh` is strictly written in portable POSIX `sh` (zero bashisms).
- **Security & HTTPS Requirement**: Both scripts require HTTPS URLs (`https://xmemo.dev/v1/skill/package`), enforce redirect validation, require zero `sudo` / root privileges, and handle zero secret tokens or authorization headers.

### Target Resolution Precedence (First Match Wins)
1. **Rule a (`XMEMO_SKILL_DIR`)**: Explicit destination directory override.
2. **Rule b (`XMEMO_SKILL_AGENT`)**: Explicit agent target (`claude-code` or `codex`).
   - `claude-code`: Installs to `${HOME}/.claude/skills/xmemo-memory`.
   - `codex`: Installs to `${CODEX_HOME:-$HOME/.codex}/skills/xmemo-memory`.
   - `openclaw`: Does not write into OpenClaw directories; outputs `For OpenClaw run: openclaw skills install xmemo` to stderr and exits with code 1.
3. **Rule c (Auto-Detection)**: Detects active agent from documented environment variables:
   - Claude Code: `CLAUDECODE=1` (or non-empty `CLAUDECODE`).
   - Codex: `CODEX_THREAD_ID`, `CODEX_SESSION_ID` (automatically injected by Codex CLI into executed commands), or `CODEX_HOME`.
4. **Rule d (Single Home Directory)**: If exactly one of `${HOME}/.claude` or `${HOME}/.codex` exists on the filesystem, installs to that agent.
5. **Rule e (Fallback)**: Defaults to `./xmemo-skill` in current working directory and prints a warning on stderr explaining that AI agents will not automatically discover skills from arbitrary directories, with instructions on how to target an agent.

### Overwrite Protection & Backup Mechanism
- If the target folder already exists, installation aborts with exit code 1 unless `XMEMO_SKILL_FORCE=1` is provided.
- When `XMEMO_SKILL_FORCE=1` is set, the existing folder is moved to `~/.xmemo/backups/skills/<agent>/<name>-<timestamp>`. Backups are never kept inside an agent's skills directory to prevent agents from loading stale backup copies.

### Post-Install Output
After extraction and verification, the installer outputs:
- The absolute installation directory path.
- The diagnostic doctor command: `node <abs_path>/scripts/xmemo-skill.mjs doctor --anonymous`.
- An actionable restart prompt: `Restart or reload your agent to pick up the skill.`.

### Testing & Pure Resolution Mode
Setting `XMEMO_SKILL_RESOLVE_ONLY=1` runs only the target resolution logic, prints the resolved path to stdout (and any warning to stderr), and exits 0 without network requests, enabling fast, isolated unit and integration testing.

