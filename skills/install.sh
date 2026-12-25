#!/bin/sh
# Install the XMemo standalone Skill with only curl and tar available.
set -eu

fail() { printf '%s\n' "XMemo Skill installer: $1" >&2; exit 1; }

resolve_target() {
  target_agent=""
  target_warning=""
  home_dir="${HOME:-}"
  codex_home="${CODEX_HOME:-${home_dir}/.codex}"
  claude_home="${home_dir}/.claude"

  # Rule a: XMEMO_SKILL_DIR if set (unchanged behaviour)
  if [ -n "${XMEMO_SKILL_DIR:-}" ]; then
    install_dir="$XMEMO_SKILL_DIR"
    target_agent="custom"

  # Rule b: XMEMO_SKILL_AGENT=claude-code|codex (explicit)
  elif [ -n "${XMEMO_SKILL_AGENT:-}" ]; then
    case "$XMEMO_SKILL_AGENT" in
      claude-code|claude)
        target_agent="claude-code"
        install_dir="${claude_home}/skills/xmemo-memory"
        ;;
      codex)
        target_agent="codex"
        install_dir="${codex_home}/skills/xmemo-memory"
        ;;
      openclaw)
        printf '%s\n' "For OpenClaw run: openclaw skills install xmemo" >&2
        exit 1
        ;;
      *)
        fail "unknown XMEMO_SKILL_AGENT: $XMEMO_SKILL_AGENT (expected: claude-code, codex)"
        ;;
    esac

  # Rule c: Auto-detect the calling agent from its documented environment
  elif [ -n "${CLAUDECODE:-}" ]; then
    target_agent="claude-code"
    install_dir="${claude_home}/skills/xmemo-memory"
  elif [ -n "${CODEX_THREAD_ID:-}" ] || [ -n "${CODEX_SESSION_ID:-}" ] || [ -n "${CODEX_HOME:-}" ]; then
    target_agent="codex"
    install_dir="${codex_home}/skills/xmemo-memory"

  # Rule d: If exactly one of ~/.claude or ~/.codex exists, use that agent
  elif [ -n "$home_dir" ] && [ -d "$claude_home" ] && [ ! -d "$codex_home" ]; then
    target_agent="claude-code"
    install_dir="${claude_home}/skills/xmemo-memory"
  elif [ -n "$home_dir" ] && [ -d "$codex_home" ] && [ ! -d "$claude_home" ]; then
    target_agent="codex"
    install_dir="${codex_home}/skills/xmemo-memory"

  # Rule e: Otherwise keep ./xmemo-skill but print a clear warning
  else
    target_agent="standalone"
    install_dir="xmemo-skill"
    target_warning="Warning: Installing to ./xmemo-skill. AI agents will not automatically load the skill from this directory.
To install for a specific agent, set XMEMO_SKILL_AGENT=claude-code|codex or XMEMO_SKILL_DIR=<path>, or use:
  npx -y @xmemo/client skill install --client <id>"
  fi
}

resolve_target

if [ -n "$target_warning" ]; then
  printf '%s\n' "$target_warning" >&2
fi

if [ "${XMEMO_SKILL_RESOLVE_ONLY:-0}" = "1" ]; then
  printf '%s\n' "$install_dir"
  exit 0
fi

case "$install_dir" in
  /|.|..) fail "refusing unsafe installation destination: $install_dir" ;;
esac
canon_cwd="$(pwd -P)"
canon_home=""
if [ -n "$home_dir" ]; then
  canon_home="$(cd -- "$home_dir" 2>/dev/null && pwd -P || printf '%s' "$home_dir")"
fi
check_parent="$(dirname -- "$install_dir")"
check_leaf="$(basename -- "$install_dir")"
if [ -d "$install_dir" ] && [ ! -L "$install_dir" ]; then
  canon_target="$(cd -- "$install_dir" 2>/dev/null && pwd -P || printf '%s' "$install_dir")"
elif [ -d "$check_parent" ]; then
  canon_parent="$(cd -- "$check_parent" 2>/dev/null && pwd -P || printf '%s' "$check_parent")"
  canon_target="${canon_parent%/}/$check_leaf"
else
  case "$install_dir" in
    /*) canon_target="$install_dir" ;;
    *) canon_target="${canon_cwd%/}/$install_dir" ;;
  esac
fi
if [ "$canon_target" = "/" ] || [ "$canon_target" = "$canon_cwd" ]; then
  fail "refusing unsafe installation destination: $install_dir"
fi
case "$canon_cwd/" in
  "$canon_target/"*) fail "refusing to install into an ancestor of current directory: $install_dir" ;;
esac
if [ -n "$canon_home" ] && { [ "$install_dir" = "$home_dir" ] || [ "$canon_target" = "$canon_home" ]; }; then
  fail "refusing to install directly into HOME: $install_dir"
fi

base_url="${XMEMO_BASE_URL:-https://xmemo.dev}"
case "$base_url" in
  *@*) fail "XMEMO_BASE_URL must not contain credentials (@)." ;;
  https://*) ;;
  *) printf '%s\n' 'XMemo Skill installer requires an HTTPS XMEMO_BASE_URL.' >&2; exit 1 ;;
esac
package_url="${base_url%/}/v1/skill/package"

if [ -L "$install_dir" ]; then
  fail "refusing symbolic link destination: $install_dir"
fi
if [ -e "$install_dir" ]; then
  if [ "${XMEMO_SKILL_FORCE:-0}" != "1" ]; then
    fail "destination already exists: $install_dir (set XMEMO_SKILL_FORCE=1 to replace and back up)"
  fi
  if [ -d "$install_dir/.git" ]; then
    fail "refusing to overwrite Git repository root: $install_dir"
  fi
  if [ -d "$install_dir" ] && [ ! -f "$install_dir/SKILL.md" ] && [ ! -f "$install_dir/scripts/xmemo-skill.mjs" ]; then
    if [ -n "$(ls -A -- "$install_dir" 2>/dev/null || true)" ]; then
      fail "refusing to overwrite non-empty non-skill directory: $install_dir"
    fi
  fi
fi

tmp_base="${TMPDIR:-${TMP:-${TEMP:-/tmp}}}"
tmp_base="${tmp_base%/}"
[ -n "$tmp_base" ] || tmp_base="/tmp"
tmp_dir="$(mktemp -d "${tmp_base}/xmemo-skill.XXXXXX" 2>/dev/null || mktemp -d 2>/dev/null || true)"
if [ -z "$tmp_dir" ] || [ ! -d "$tmp_dir" ]; then
  rand_hex="$(od -An -N8 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n' || date +%s)"
  tmp_dir="${tmp_base}/xmemo-skill.$$.${rand_hex}"
  mkdir -m 0700 -- "$tmp_dir" || fail "cannot create exclusive temporary directory"
fi
cleanup() { rm -rf -- "$tmp_dir"; }
trap cleanup 0
# A signal must stop the install: carrying on after cleanup would move the
# existing skill into the backup directory with nothing left to replace it.
trap 'cleanup; trap - 0; exit 1' HUP INT TERM

mkdir -m 0700 -- "$tmp_dir/extract" || fail "cannot create temporary extraction directory"

effective_url="$(curl --fail --show-error --silent --location --globoff --connect-timeout 15 --max-time 120 --max-filesize 33554432 \
  --max-redirs 5 --proto '=https' --proto-redir '=https' \
  --write-out '%{url_effective}' "$package_url" -o "$tmp_dir/xmemo-skill.tar.gz")" || fail "download failed"

case "$effective_url" in
  *@*) fail "refusing redirect URL containing credentials" ;;
esac
base_host="$(printf '%s' "$base_url" | sed -e 's|^https://||' -e 's|/.*$||' -e 's|:.*$||')"
eff_host="$(printf '%s' "$effective_url" | sed -e 's|^https://||' -e 's|/.*$||' -e 's|:.*$||')"
case "$eff_host" in
  "$base_host"|xmemo.dev|*.xmemo.dev|github.com|*.githubusercontent.com) ;;
  *) fail "refusing untrusted redirect host: $eff_host" ;;
esac

if tar -tvf "$tmp_dir/xmemo-skill.tar.gz" | grep -E '^[lhbcps]' >/dev/null 2>&1; then
  fail "archive contains disallowed links or special device entries"
fi
if tar -tf "$tmp_dir/xmemo-skill.tar.gz" | grep -E '(^/|(^|/)\.\.(/|$))' >/dev/null 2>&1; then
  fail "archive contains unsafe path traversal entries"
fi

(cd -- "$tmp_dir" && tar --no-same-owner --no-same-permissions -xzf xmemo-skill.tar.gz -C extract 2>/dev/null || tar -xzf xmemo-skill.tar.gz -C extract) || fail "archive extraction failed"
if find "$tmp_dir/extract" -type l | grep -q . 2>/dev/null; then
  fail "archive contains disallowed symbolic links"
fi
[ -f "$tmp_dir/extract/scripts/xmemo-skill.mjs" ] || fail "archive does not contain xmemo-skill"

if [ -e "$install_dir" ]; then
  backup_agent="${target_agent:-standalone}"
  backup_dir="${home_dir:-.}/.xmemo/backups/skills/${backup_agent}"
  backup_ts="$(date +%Y%m%d%H%M%S)-$$"
  backup_name="$(basename -- "$install_dir")-${backup_ts}"
  backup_dest="${backup_dir}/${backup_name}"
  mkdir -p -- "$backup_dir" || fail "cannot create backup directory: $backup_dir"
  mv -- "$install_dir" "$backup_dest" || fail "failed to back up existing directory to $backup_dest"
  printf '%s\n' "Backed up existing installation to $backup_dest"
fi

parent_dir="$(dirname -- "$install_dir")"
if [ "$parent_dir" != "." ] && [ ! -d "$parent_dir" ]; then
  mkdir -p -- "$parent_dir" || fail "cannot create parent directory for $install_dir"
fi
if ! mv -- "$tmp_dir/extract" "$install_dir" 2>/dev/null; then
  rm -rf -- "$install_dir" 2>/dev/null || true
  if ! cp -RP -- "$tmp_dir/extract" "$install_dir"; then
    rm -rf -- "$install_dir" 2>/dev/null || true
    if [ -n "${backup_dest:-}" ] && [ -e "$backup_dest" ] && mv -- "$backup_dest" "$install_dir"; then
      fail "could not finalize installation; restored the previous installation"
    fi
    fail "could not finalize installation"
  fi
fi

abs_install_dir="$(cd -- "$install_dir" && pwd -P)"
doctor_script="$abs_install_dir/scripts/xmemo-skill.mjs"
[ -f "$doctor_script" ] || fail "installation verification failed: missing $doctor_script"

printf '%s\n\n' "Installed XMemo Skill to $abs_install_dir"
printf '%s\n' "To verify the installation:"
printf '  node "%s" doctor --anonymous\n\n' "$doctor_script"
printf '%s\n' "Restart or reload your agent to pick up the skill."
