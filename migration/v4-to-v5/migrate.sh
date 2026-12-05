#!/usr/bin/env bash
set -euo pipefail

# One tested script for the v4 -> v5 switch of ONE machine: every mechanical step of
# docs/migration/v4-to-v5-prompt.md lives here, so the prompt only carries the owner's decisions, "run phase X, read its
# output, stop on a non-zero exit and tell the owner", and what to check by eye.
#
# It sits beside the converter (migration/v4-to-v5/), is deleted with it once every machine is on v5, and is never
# product code (scripts/validate/migration-isolated.sh keeps the folder isolated). Its tests are
# tests/unit/migrate-sh*.test.ts and run it in temp dirs with FAKE fy, fyd, tmux, brew, nix, xattr, sleep, ps, bun.
#
# USAGE   migrate.sh <phase> [--notes FILE] [phase options]
#   preflight [--kind homebrew|nix-profile|standalone|manual]   tools, versions, release, disk; creates the notes file
#   baseline  --asks-open N [--answered-ask TEXT]               what v4 holds now (names, ids, lanes, panes; no secrets)
#   quiet     --owner-confirmed                                 prove no pane writes, stop the v4 daemon, prove it again
#   backup    --owner-yes                                       converter dry run on H (nothing moved), then mv H B
#   convert                                                     the converter real run (the dry run passed in backup)
#   install   [--rehearsal-build DIR]                           put v5 programs in place (never starts the daemon)
#   start                                                       fyd --check, one deliberate daemon start, then config check
#   verify                                                      compare v5 with the baseline, print a table, fy doctor
#   rollback  --owner-yes [--restart]                           back to v4 exactly as recorded
#
# NOTES FILE. `preflight` creates it (a path beside HOME, or --notes) and prints `NOTES=<path>`; every later phase
# takes it with --notes FILE or MIGRATE_NOTES. It holds KEY=value lines (paths, versions, the original PATH, whether
# FY_URL / FY_PORT were set; NEVER a secret value) and `# milestone` lines. A phase writes its milestone BEFORE it acts
# (`# backing-up`) and the done line AFTER (`# backed-up`), so a rollback sees an interrupted step.
#
# EXIT CODES. 0 done. 1 refused or failed. 2 could not be inspected (a tool returned an error, a home is unreadable).
# 3 and 2 from the converter are passed through by `convert`. 64 usage.
#
# NEVER: read a secret or credential file, print a value, `tmux kill-server`, pkill, killall, `fy daemon reset`.
# The script reads only names and metadata (layout-version, terminal-pane.json, `config/logins/` file NAMES).
# Functions below exist only where a step repeats; a phase is otherwise one linear block under its `case` arm.

say() { echo "$@"; }
fail() {
  echo "❌ $*" >&2
  exit 1
}
unreadable() {
  echo "❌ $*" >&2
  exit 2
}
usage() {
  echo "usage: migrate.sh <preflight|baseline|quiet|backup|convert|install|start|verify|rollback> [--notes FILE] [options]" >&2
  exit 64
}

# FY_URL may carry a credential (user:pass@, a query, a fragment). It is cleaned to scheme://host:port BEFORE the first child
# process of ANY phase (even the CONVERTER_DIR lookup below), so no child (fy --version, tmux, git, bun ...) ever inherits the
# raw value. The raw text stays in a plain (never exported) shell variable only for preflight's own checks; an address that
# does not parse is dropped from the environment, and preflight refuses it from the raw text.
RAW_FY_URL=""
if [ -n "${FY_URL+x}" ]; then
  RAW_FY_URL="${FY_URL}"
  scrub_re='^(https?)://([^/?#]*)'
  if [[ ${FY_URL} =~ ${scrub_re} ]]; then
    export FY_URL="${BASH_REMATCH[1]}://${BASH_REMATCH[2]##*@}"
  else
    unset FY_URL
  fi
fi

PIN_URL="http://127.0.0.1:9"
QUIET_TRIES="${MIGRATE_QUIET_TRIES:-10}"
CONVERTER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# What the owner chose NOT to carry (ruling !A516). The items are left-behind.txt, the file the converter reads for its own
# report, so the prompt and the report say the same words. $1 is the path the v4 home stays at.
left_behind() {
  local item
  echo "Left behind (not carried to v5, by the owner's choice):"
  while IFS= read -r item; do
    [ -n "${item}" ] && echo "  - ${item}"
  done <"${CONVERTER_DIR}/left-behind.txt"
  echo "v4's home is kept untouched at $1, so you can look back at any of it."
  echo "To look: open that folder, or copy it and run v4's fy against the copy (FY_HOME=<copy>). Do not start v4 on the original."
}

# ---------------------------------------------------------------- arguments
[ "$#" -ge 1 ] || usage
phase="$1"
shift
notes_opt="${MIGRATE_NOTES:-}"
kind_opt=""
asks_open=""
answered_ask=""
owner_yes=0
owner_quiet=0
rehearsal_build=""
restart_ferrets=0
while [ "$#" -gt 0 ]; do
  case "$1" in
  --notes) notes_opt="${2:-}" && shift 2 ;;
  --kind) kind_opt="${2:-}" && shift 2 ;;
  --asks-open) asks_open="${2:-}" && shift 2 ;;
  --answered-ask) answered_ask="${2:-}" && shift 2 ;;
  --owner-yes) owner_yes=1 && shift ;;
  --owner-confirmed) owner_quiet=1 && shift ;;
  --rehearsal-build) rehearsal_build="${2:-}" && shift 2 ;;
  --restart) restart_ferrets=1 && shift ;;
  *) usage ;;
  esac
done
case "${phase}" in
preflight | baseline | quiet | backup | convert | install | start | verify | rollback) ;;
*) usage ;;
esac

# ---------------------------------------------------------------- notes
NOTES="${notes_opt}"
note_get() { sed -n "s/^$1=//p" "${NOTES}" | tail -n 1; }
note_set() {
  case "$2" in *$'\n'*) fail "refusing to record a multi-line value for $1" ;; esac
  printf '%s=%s\n' "$1" "$2" >>"${NOTES}"
}
mark() { echo "# $1" >>"${NOTES}"; }
has_mark() { grep -qx "# $1" "${NOTES}"; }

# The recorded programs and environment. v4 and v5 programs are always called by ABSOLUTE path with an environment
# this script chose, so nothing here depends on (or changes) the agent's own PATH, FY_URL, FY_HOME or FY_PORT:
# EVERY call gets the home and the port recorded at preflight, never the ones the caller's shell holds now.
resolve() { bash -c 'PATH="$1"; command -v "$2"' _ "$1" "$2"; }
v5_path() {
  local build
  build="$(note_get REHEARSAL_BUILD)"
  if [ -n "${build}" ]; then echo "${build}:$(note_get ORIG_PATH)"; else note_get ORIG_PATH; fi
}
# fy_pin PATH URL cmd...: URL "-" means FY_URL unset. Home and port come from the notes (port: set to the recorded value, or unset).
fy_pin() {
  local path="$1" url="$2" home
  shift 2
  home="$(note_get H)"
  if [ "${url}" = "-" ]; then
    if [ "$(note_get FY_PORT_STATE)" = set ]; then
      env -u FY_URL FY_HOME="${home}" FY_PORT="$(note_get FY_PORT)" PATH="${path}" "$@"
    else
      env -u FY_URL -u FY_PORT FY_HOME="${home}" PATH="${path}" "$@"
    fi
  elif [ "$(note_get FY_PORT_STATE)" = set ]; then
    env FY_URL="${url}" FY_HOME="${home}" FY_PORT="$(note_get FY_PORT)" PATH="${path}" "$@"
  else
    env -u FY_PORT FY_URL="${url}" FY_HOME="${home}" PATH="${path}" "$@"
  fi
}
# fy of the v4 era: the original PATH and FY_URL (a plain loopback address, no query) exactly as preflight recorded them.
orig_env() {
  if [ "$(note_get FY_URL_STATE)" = set ]; then
    fy_pin "$(note_get ORIG_PATH)" "$(note_get FY_URL)" "$@"
  else
    fy_pin "$(note_get ORIG_PATH)" - "$@"
  fi
}
fy4() { orig_env "$(resolve "$(note_get ORIG_PATH)" fy)" "$@"; }
# fy of v5: its PATH, no FY_URL (it talks to the v5 daemon); `pinned` adds the dummy address so nothing starts a daemon.
v5_fy() { resolve "$(v5_path)" fy; }
v5_fyd() { resolve "$(v5_path)" fyd; }
# The SHA-256 of a file, first 12 hex digits (the id-list hashes verify prints; no value is ever hashed here).
sha256_of() { { sha256sum "$1" 2>/dev/null || shasum -a 256 "$1"; } | cut -c1-12; }
fy5() { fy_pin "$(v5_path)" - "$(v5_fy)" "$@"; }
fy5_pinned() { fy_pin "$(v5_path)" "${PIN_URL}" "$(v5_fy)" "$@"; }
fyd5_pinned() { fy_pin "$(v5_path)" "${PIN_URL}" "$(v5_fyd)" "$@"; }

# A path's canonical form even when its last part is absent (a moved home): the parent resolved, the name kept.
canon() {
  local parent
  if [ -d "$1" ]; then
    (cd "$1" && pwd -P)
  else
    parent="$(cd "$(dirname "$1")" 2>/dev/null && pwd -P)" || parent="$(dirname "$1")"
    printf '%s/%s\n' "${parent}" "$(basename "$1")"
  fi
}
# A rehearsal is for a fake home only: refuse the default home, by name and by where it really is, BEFORE any change.
rehearsal_refuse() {
  if [ "$1" = "${HOME}/.ferretry" ] || [ "$(canon "$1")" = "$(canon "${HOME}/.ferretry")" ]; then
    fail "rehearsal mode (MIGRATE_REHEARSAL=1) refuses the default home ${HOME}/.ferretry: it is never for a real home. Nothing was changed"
  fi
}
# Every phase that stops, moves or converts re-checks what preflight proved.
rehearsal_phase_guard() {
  if [ "$(note_get REHEARSAL)" = 1 ]; then rehearsal_refuse "$1"; fi
}

# tmux pane list, one "<pane id> <activity>" line per pane; non-zero when tmux cannot be read.
quiet_check() { # $1 socket. 0 quiet for 60 s, 1 still writing after QUIET_TRIES tries, 2 tmux could not be read.
  local n=0 before after
  while [ "${n}" -lt "${QUIET_TRIES}" ]; do
    before="$(tmux -S "$1" list-panes -a -F '#{pane_id} #{window_activity}')" || return 2
    sleep 60
    after="$(tmux -S "$1" list-panes -a -F '#{pane_id} #{window_activity}')" || return 2
    [ "$(sort <<<"${before}")" = "$(sort <<<"${after}")" ] && return 0
    n=$((n + 1))
  done
  return 1
}

# 0 when a daemon may be running at ${H}; 1 only when EVERY signal says it is not. Sets DAEMON_WHY to the reason either way.
# No process name, executable or command line is ever read or matched (a wrapped or source-hosted daemon is not called
# `fyd`, and a name proves nothing about which home a process owns). The daemon is RUNNING if any of:
#   (a) ${H}/run/daemon.json exists and names a PID that `kill -0` reaches (also "not permitted": it exists, it is another
#       user's). A file that cannot be parsed, or names no usable PID, is UNKNOWN, and unknown counts as running;
#   (b) the socket recorded in that file (or the documented ${H}/run/fyd.sock) accepts a connection, or the loopback
#       port recorded in it does;
#   (c) the state cannot be determined for any reason (a tool is missing, an answer is unreadable).
DAEMON_WHY=""
daemon_live() {
  local run="${H}/run/daemon.json" pid="" sock="" host="" port="" err="" rc=0 fields
  if [ -e "${run}" ] || [ -L "${run}" ]; then
    if ! fields="$(jq -r '[(.pid | if type == "number" and . == floor and . > 0 then tostring else "" end),
        (.socket | if type == "string" then . else "" end),
        (.host | if type == "string" then . else "" end),
        (.port | if type == "number" and . == floor and . > 0 and . < 65536 then tostring else "" end)] | join("\t")' "${run}" 2>/dev/null)"; then
      DAEMON_WHY="${run} exists but cannot be read as a daemon record, so whether a daemon runs is UNKNOWN"
      return 0
    fi
    IFS=$'\t' read -r pid sock host port <<<"${fields}"
    if ! [[ ${pid} =~ ^[1-9][0-9]*$ ]]; then
      DAEMON_WHY="${run} names no usable process id, so whether a daemon runs is UNKNOWN"
      return 0
    fi
    err="$(kill -0 "${pid}" 2>&1)" || rc=$?
    if [ "${rc}" -eq 0 ] || [[ ${err} == *ermitted* ]]; then
      DAEMON_WHY="the daemon recorded in ${run} is alive (process ${pid})"
      return 0
    fi
  fi
  local candidate
  for candidate in "${sock}" "${H}/run/fyd.sock"; do
    [ -n "${candidate}" ] || continue
    [ -S "${candidate}" ] || continue
    rc=0
    command -v curl >/dev/null 2>&1 || {
      DAEMON_WHY="a socket exists at ${candidate} and curl is missing to test it, so whether a daemon runs is UNKNOWN"
      return 0
    }
    curl -s -o /dev/null --max-time 3 --unix-socket "${candidate}" http://localhost/ >/dev/null 2>&1 || rc=$?
    if [ "${rc}" -ne 7 ]; then
      DAEMON_WHY="the socket ${candidate} answers"
      return 0
    fi
  done
  if [ -n "${port}" ] && [[ ${host} =~ ^[0-9A-Za-z.:-]*$ ]]; then
    case "${host}" in "" | 0.0.0.0 | ::) host=127.0.0.1 ;; esac
    if (exec 3<>"/dev/tcp/${host}/${port}") 2>/dev/null; then
      DAEMON_WHY="the port ${host}:${port} recorded in ${run} answers"
      return 0
    fi
  fi
  DAEMON_WHY="no live daemon record, no answering socket, no answering port at ${H}"
  return 1
}

# A version string from `<program> --version`: three numbers.
version_of() {
  local out
  out="$("$@" --version)" || return 1
  [[ ${out} =~ ([0-9]+\.[0-9]+\.[0-9]+) ]] || return 1
  echo "${BASH_REMATCH[1]}"
}
# The same, with the recorded home and port pinned (v5 programs: their PATH; v4 programs: the original PATH and FY_URL).
v5_version() { version_of fy_pin "$(v5_path)" - "$1"; }
v4_version_of() { version_of orig_env "$1"; }
# The v4 line this converter reads: 4.291.10 or later of 4.291.x, or any 4.296.x (the line the owner's machine runs; v4 is
# frozen there until the cutover, so no v4 release changes a stored file). One pattern, so every check agrees.
V4_LINE_RE='^4\.(291|296)\.'

# macOS: drop the quarantine attribute from a file. An absent attribute is expected (exit 1 of the probe), not an error.
unquarantine() {
  local file="$1" status=0
  [ "${MIGRATE_OS:-$(uname -s)}" = Darwin ] || return 0
  xattr -p com.apple.quarantine "${file}" >/dev/null 2>&1 || status=$?
  [ "${status}" -eq 0 ] || return 0
  xattr -d com.apple.quarantine "${file}"
}

[ "${phase}" = preflight ] || {
  [ -n "${NOTES}" ] || fail "pass the notes file: --notes FILE (or MIGRATE_NOTES); preflight printed it"
  [ -f "${NOTES}" ] || fail "no notes file at ${NOTES}"
}

case "${phase}" in

# ================================================================ preflight
preflight)
  say "📝 preflight: tools, v4 version, released v5, disk, home"
  # EVERY external tool a later phase calls, so a missing one stops here and not at verify, after the backup. (nix, brew, curl and
  # xattr are optional and each checked where it is used.)
  missing_tools=""
  for tool in bash jq tmux bun git awk basename cat chmod cmp comm cp date df dirname du env find grep ls mkdir mktemp mv rm sed sleep sort stat tail tr uname wc; do
    command -v "${tool}" >/dev/null || missing_tools="${missing_tools:+${missing_tools}, }${tool}"
  done
  [ -z "${missing_tools}" ] || fail "not on PATH: ${missing_tools}; install them and run preflight again"
  H="${FY_HOME:-$HOME/.ferretry}"
  # A rehearsal never touches the default home: refused here, before anything is read, stopped, moved or converted.
  if [ "${MIGRATE_REHEARSAL:-}" = 1 ]; then rehearsal_refuse "${H}"; fi
  # The converter's bun.lock is written by the devshell's bun and an older bun cannot read it, so `convert` would die on
  # `bun install --frozen-lockfile` after the quiet window and the backup. Refused here, before anything is stopped or copied.
  need_bun="$(tr -d "[:space:]" 2>/dev/null <"${CONVERTER_DIR}/bun-version")" || need_bun=""
  [[ ${need_bun} =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "${CONVERTER_DIR}/bun-version does not hold a bun version: this is not an intact checkout"
  have_bun="$(version_of bun)" || fail "'bun --version' printed no version; install bun ${need_bun} or later and run preflight again"
  IFS=. read -r -a need_parts <<<"${need_bun}"
  IFS=. read -r -a have_parts <<<"${have_bun}"
  for i in 0 1 2; do
    [ "${have_parts[i]}" -eq "${need_parts[i]}" ] && continue
    [ "${have_parts[i]}" -gt "${need_parts[i]}" ] || fail "bun ${have_bun} cannot read the converter's lockfile; install bun ${need_bun} or later (the Ferretry dev shell has it; bun.sh/docs/installation) and run preflight again"
    break
  done
  [ -d "${H}" ] || fail "no Ferretry home at ${H}"
  [ -f "${H}/layout-version" ] || fail "${H} has no layout-version: it is not a v4 home (a v5 home has none)"
  [ "$(cat "${H}/layout-version")" = 2 ] || fail "${H}/layout-version is not 2: the converter reads layout 2 of 4.291.x and 4.296.x only"

  v4_fy="$(command -v fy)" || fail "fy is not on PATH"
  v4_fyd="$(command -v fyd)" || fail "fyd is not on PATH"
  v4_worker=""
  if worker="$(command -v fyd-browser-worker)"; then v4_worker="${worker}"; fi # absent on a very old install: expected
  v4_version="$(version_of "${v4_fy}")" || fail "'${v4_fy} --version' printed no version"
  [[ ${v4_version} =~ ^4\.(291|296)\.([0-9]+)$ ]] || fail "fy is ${v4_version}; the converter needs 4.291.10 or later of 4.291.x, or 4.296.x (bring v4 up first, by the install kind)"
  [ "${BASH_REMATCH[1]}" = 296 ] || [ "${BASH_REMATCH[2]}" -ge 10 ] || fail "fy is ${v4_version}; 4.291.10 is the first v4 that refuses the jump to 5.x without --major: update to it first (never 'fy daemon update --yes' bare)"

  # The converter and the programs come from ONE released tag, which is the checkout this script lives in.
  src="$(git -C "${CONVERTER_DIR}" rev-parse --show-toplevel)" || fail "this script is not inside a git checkout"
  commit="$(git -C "${src}" rev-parse HEAD)"
  [ -z "$(git -C "${src}" status --porcelain)" ] || fail "the checkout ${src} has local changes; use a fresh clone at the release tag"
  tag=""
  if tag="$(git -C "${src}" describe --tags --exact-match HEAD 2>/dev/null)" && [[ ${tag} =~ ^v5\.[0-9]+\.[0-9]+$ ]]; then
    say "✅ this checkout is the released tag ${tag}"
  else
    tag=""
    [ "${MIGRATE_REHEARSAL:-}" = 1 ] || fail "this checkout is not exactly a released v5 tag (v5.N.N). The real switch runs only from a released 5.0: clone the tag and run this script from there"
    say "⚠️ MIGRATE_REHEARSAL=1: an untagged checkout is allowed for a rehearsal in a sandbox with a fake home only"
  fi

  # Install kind.
  kind="${kind_opt}"
  if [ -z "${kind}" ]; then
    kind=standalone
    if command -v brew >/dev/null && casks="$(brew list --cask 2>/dev/null)"; then # a non-zero here means "no usable cask support": not homebrew
      grep -qxE 'ferretry(@4)?' <<<"${casks}" && kind=homebrew
    fi
    if [ "${kind}" = standalone ] && command -v nix >/dev/null && profile="$(nix profile list 2>/dev/null)"; then # non-zero: nix profile unusable, not a profile install
      grep -q 'github:kirinnee/ferretry' <<<"${profile}" && kind=nix-profile
    fi
  fi
  case "${kind}" in homebrew | nix-profile | standalone | manual) ;; *) fail "unknown install kind '${kind}' (homebrew, nix-profile, standalone, manual)" ;; esac
  say "📝 install kind: ${kind}"

  # A released v5 must exist for that kind.
  if [ -n "${tag}" ]; then
    case "${kind}" in
    homebrew)
      available="$(brew info --cask --json=v2 kirinnee/ferretry/ferretry | jq -r '.casks[0].version')" || fail "cannot read the cask version (brew info)"
      [ "${available}" = "${tag#v}" ] || fail "the Homebrew cask offers ${available}, not ${tag#v}: v5 is not released through Homebrew yet"
      ;;
    nix-profile)
      nix flake metadata --json "github:kirinnee/ferretry/${tag}" >/dev/null || fail "nix cannot see github:kirinnee/ferretry/${tag}"
      ;;
    standalone | manual) say "📝 ${kind}: release files are checked by the install itself (it fails closed, rollback handles it)" ;;
    esac
  fi

  # Disk: the new home needs about as much as the old one, on the same filesystem.
  used_kb="$(du -sk "${H}" | awk '{print $1}')" || unreadable "cannot measure ${H}"
  avail_kb="$(df -Pk "$(dirname "${H}")" | awk 'NR==2 {print $4}')" || unreadable "cannot read free space"
  [ "${avail_kb}" -ge "${used_kb}" ] || fail "not enough free space beside ${H}: need about ${used_kb} KB, ${avail_kb} KB free"

  # FY_URL: only scheme://host:port of THIS machine's loopback is ever recorded. Credentials (user:pass@), a query, a
  # fragment or a path are never copied or printed; a remote address cannot be proven to be the daemon of this home.
  url_state="unset"
  url_base=""
  url_extra=""
  if [ -n "${RAW_FY_URL}" ]; then
    url_re='^(https?)://([^/?#]*)(.*)$'
    [[ ${RAW_FY_URL} =~ ${url_re} ]] || fail "FY_URL is set but is not an http(s) address. Unset it for the switch (nothing was recorded)"
    url_scheme="${BASH_REMATCH[1]}"
    url_auth="${BASH_REMATCH[2]}"
    url_rest="${BASH_REMATCH[3]}"
    case "${url_auth}" in *@*) fail "FY_URL carries credentials before the host. Unset it for the switch: fy reaches the daemon of ${H} without it (nothing was recorded)" ;; esac
    loopback_re='^(localhost|127(\.[0-9]{1,3}){3}|\[::1\])(:[0-9]{1,5})?$'
    [[ ${url_auth} =~ ${loopback_re} ]] || fail "FY_URL names a host that is not this machine's loopback, so it cannot be proven to be the daemon of ${H}. Unset it for the switch (nothing was recorded)"
    url_state="set"
    url_base="${url_scheme}://${url_auth}"
    if [ -n "${url_rest}" ] && [ "${url_rest}" != "/" ]; then url_extra=present; fi
  fi
  port_state="unset"
  port_value=""
  if [ -n "${FY_PORT+x}" ]; then
    [[ ${FY_PORT} =~ ^[0-9]{1,5}$ ]] || fail "FY_PORT is set but is not a plain port number. Unset it or fix it for the switch (nothing was recorded)"
    port_state="set"
    port_value="${FY_PORT}"
  fi

  stamp="${MIGRATE_STAMP:-$(date -u +%Y-%m-%d-%H%M)}"
  if [ -z "${NOTES}" ]; then NOTES="${HOME}/v4-to-v5-${stamp}.notes"; fi
  (
    set -o noclobber
    : >"${NOTES}"
  ) || fail "notes file ${NOTES} already exists; pass a new --notes or remove it yourself"
  chmod 600 "${NOTES}"
  note_set STAMP "${stamp}"
  note_set H "${H}"
  note_set B "${H}-before-${stamp}"
  note_set SRC "${src}"
  note_set COMMIT "${commit}"
  note_set TAG "${tag}"
  note_set KIND "${kind}"
  note_set REHEARSAL "${MIGRATE_REHEARSAL:-0}"
  note_set V4_VERSION "${v4_version}"
  note_set V4_FY "${v4_fy}"
  note_set V4_FYD "${v4_fyd}"
  note_set V4_WORKER "${v4_worker}"
  note_set ORIG_PATH "${PATH}"
  note_set H_CANON "$(canon "${H}")"
  note_set FY_URL_STATE "${url_state}"
  if [ "${url_state}" = set ]; then
    note_set FY_URL "${url_base}"
    note_set FY_URL_EXTRA "${url_extra:-none}"
    if [ -n "${url_extra}" ]; then say "⚠️ FY_URL carries more than scheme://host:port (a path, query or fragment: query present). Only the address is recorded; rollback uses the address alone. The extra part is never copied."; fi
  fi
  note_set FY_PORT_STATE "${port_state}"
  if [ "${port_state}" = set ]; then note_set FY_PORT "${port_value}"; fi
  mark preflighted
  left_behind "$(note_get B)"
  say "✅ preflight passed: v4 ${v4_version} -> ${tag:-rehearsal}, kind ${kind}, home ${H}"
  say "NOTES=${NOTES}"
  ;;

# ================================================================ baseline
baseline)
  H="$(note_get H)"
  v4_fy="$(note_get V4_FY)"
  [[ ${asks_open} =~ ^[0-9]+$ ]] || fail "--asks-open N is required: the owner opens the app's Agenda and reads how many asks are open"
  base="$(dirname "${NOTES}")/v4-baseline-$(note_get STAMP)"
  mkdir -m 700 "${base}" || fail "baseline folder ${base} already exists"
  mark baselining
  say "📝 baseline into ${base}"

  # Ferrets: id, callsign (v4 `teammate`) AND title (v4 `name`) kept separately, parent, state.
  orig_env "${v4_fy}" ps -a --json >"${base}/ps.raw.json" || fail "v4 'fy ps -a --json' failed"
  jq -e 'type == "array" and all(.[]; (.config.id | type) == "string")' "${base}/ps.raw.json" >/dev/null || fail "v4 'fy ps -a --json' did not print a list of ferrets"
  jq -S '[.[] | {id: .config.id, callsign: (.config.teammate // null), title: (.config.name // null), parent: (.config.parent // null), status: (.state.status // null)}] | sort_by(.id)' "${base}/ps.raw.json" >"${base}/ferrets.json"
  rm -f "${base}/ps.raw.json"

  # Live panes: the owner map from terminal-pane.json (ids and handles only) and tmux's own list.
  : >"${base}/pane-owners.raw"
  for f in "${H}"/state/sessions/*/terminal-pane.json; do
    [ -e "${f}" ] || continue
    jq -r '[.sessionId, .tmuxSession, .paneId] | @tsv' "${f}" >>"${base}/pane-owners.raw" || fail "cannot parse ${f}"
  done
  sort "${base}/pane-owners.raw" >"${base}/pane-owners.tsv"
  rm -f "${base}/pane-owners.raw"
  if [ -S "${H}/tmux.sock" ]; then
    panes="$(tmux -S "${H}/tmux.sock" list-panes -a -F '#{session_name} #{pane_id}')" || unreadable "tmux could not be read at ${H}/tmux.sock"
    sort <<<"${panes}" >"${base}/panes.txt"
  else
    [ ! -s "${base}/pane-owners.tsv" ] || unreadable "ferrets own panes but ${H}/tmux.sock is not there"
    : >"${base}/panes.txt"
  fi
  if [ -s "${base}/panes.txt" ] || [ -s "${base}/pane-owners.tsv" ]; then note_set PANES "$(wc -l <"${base}/panes.txt" | tr -d ' ')"; else
    note_set PANES none
    say "📝 no live ferret panes: the empty-fleet path (the pane checks are skipped, never failed)"
  fi
  awk -F'\t' '{print $1}' "${base}/pane-owners.tsv" >"${base}/restart-ids.txt"

  # Board: every state, private cards too, ids and lanes; a state at the 500-card page limit is a stop.
  for s in open closed dropped; do
    orig_env "${v4_fy}" board --project all --state "${s}" --all --json >"${base}/board-${s}.raw.json" || fail "v4 'fy board --state ${s}' failed"
    jq -S '{truncated: (.nextCursor != null), cards: ([.cards[] | {id, laneId}] | sort_by(.id))}' "${base}/board-${s}.raw.json" >"${base}/board-${s}.json" || fail "cannot read the v4 board (${s})"
    rm -f "${base}/board-${s}.raw.json"
    [ "$(jq -r '.truncated' "${base}/board-${s}.json")" = false ] || fail "the v4 board has more than 500 ${s} tasks; fy board cannot page past that: tell the owner"
  done

  # Login names (file names only) and secret NAMES (never values).
  : >"${base}/logins.raw"
  for f in "${H}"/config/logins/*.yaml; do
    [ -e "${f}" ] || continue
    basename "${f}" .yaml >>"${base}/logins.raw"
  done
  sort "${base}/logins.raw" >"${base}/logins.txt"
  rm -f "${base}/logins.raw"
  secret_listing="$(orig_env "${v4_fy}" secret ls --json)" || fail "v4 'fy secret ls --json' failed"
  jq -e '(.health // "ok") != "damaged" and (.secrets | type) == "array"' <<<"${secret_listing}" >/dev/null || fail "the v4 secret store is damaged or unreadable; do not go on"
  jq -r '[.secrets[].name] | sort | .[]' <<<"${secret_listing}" >"${base}/secrets.txt"
  secret_listing=""

  # The Claude connector, read from its files (no daemon call): the switch from config/daemon.json, and how many grants are
  # live (not revoked) in state/connector/connector.json. verify compares both with v5's.
  connector_on=false
  if [ -f "${H}/config/daemon.json" ]; then
    [ "$(jq -r '.connector.enabled // false' "${H}/config/daemon.json" 2>/dev/null || echo false)" = true ] && connector_on=true
  fi
  connector_grants=0
  if [ -f "${H}/state/connector/connector.json" ]; then
    connector_grants="$(jq '[.grants[] | select(.revokedAt == null)] | length' "${H}/state/connector/connector.json")" || fail "cannot read the v4 connector state (state/connector/connector.json); do not go on. Nothing was changed. Fix it (restore it from your v4 backup, or correct the JSON), or move it aside in the v4 home (mv state/connector/connector.json state/connector/connector.json.damaged) to move WITHOUT the connector's approved apps: Claude then signs in again"
  fi
  printf '%s %s\n' "${connector_on}" "${connector_grants}" >"${base}/connector.txt"

  note_set BASE "${base}"
  note_set ASKS_OPEN "${asks_open}"
  note_set ASKS_ANSWERED "${answered_ask}"
  mark baselined
  say "✅ baseline: $(jq 'length' "${base}/ferrets.json") ferrets, $(wc -l <"${base}/pane-owners.tsv" | tr -d ' ') live panes, $(wc -l <"${base}/logins.txt" | tr -d ' ') logins, $(wc -l <"${base}/secrets.txt" | tr -d ' ') secret names, ${asks_open} open asks"
  ;;

# ================================================================ quiet
quiet)
  H="$(note_get H)"
  v4_fy="$(note_get V4_FY)"
  [ "${owner_quiet}" = 1 ] || fail "ask the owner first, then pass --owner-confirmed. They must say: no ferret is mid-turn, phone approvals and input holds are settled, no loop or timer runs inside a harness, and nobody will message a ferret or type into a pane"
  has_mark baselined || fail "run baseline first"
  rehearsal_phase_guard "${H}"
  mark quieting
  sock="${H}/tmux.sock"
  empty=0
  [ "$(note_get PANES)" = none ] && empty=1

  if [ "${empty}" = 0 ]; then
    say "⚙️ no pane writes for 60 s (before stopping the daemon)"
    status=0
    quiet_check "${sock}" || status=$?
    case "${status}" in 0) ;; 1) fail "a pane kept writing for ${QUIET_TRIES} minutes: wait for the ferret and run quiet again" ;; *) unreadable "tmux could not be read at ${sock}" ;; esac
  else
    say "📝 empty fleet: no pane to watch"
  fi

  say "⚙️ stopping the v4 daemon (tmux and every pane keep running)"
  orig_env "${v4_fy}" daemon stop || fail "'fy daemon stop' failed"
  mark v4-daemon-stopped

  if [ "${empty}" = 0 ]; then
    status=0
    quiet_check "${sock}" || status=$?
    case "${status}" in 0) ;; 1) fail "a pane kept writing after the daemon stopped: tell the owner not to type into panes, then run quiet again" ;; *) unreadable "tmux could not be read at ${sock} after the daemon stopped" ;; esac
    tmux -S "${sock}" ls >/dev/null || unreadable "the tmux server at ${sock} is gone after the daemon stopped"
  fi

  # Nothing half-done: pending agenda files, the fleet apply lock, a share migration journal.
  [ -d "${H}/state/sessions" ] && [ -r "${H}/state/sessions" ] && [ -x "${H}/state/sessions" ] || unreadable "cannot read ${H}/state/sessions"
  for d in "${H}"/state/sessions/*/; do
    [ -d "${d}" ] || continue
    { [ -r "${d}" ] && [ -x "${d}" ]; } || unreadable "cannot read ${d}"
  done
  found=0
  queued=""
  emptyq=""
  oddq=""
  for f in "${H}"/state/sessions/*/agenda-*.pending.json "${H}"/state/sessions/*/agenda-*.pending "${H}/fleet/.fy-fleet-apply.lock" "${H}"/fleet/shared/*/.migration-journal; do
    if [ -e "${f}" ]; then
      # agenda-changes.pending.json is v4's QUEUE of agenda-change notices for a ferret's next turn end. It is queued
      # state, not an in-flight write: a quiet window has no turns, so it can never drain, and starting v4 does not
      # drain it. It is not "pending" here; convert carries it into v5's own queue (steps/agenda.ts).
      case "${f}" in
      */agenda-changes.pending.json)
        # Say what convert will really do with each file (steps/agenda.ts carryChanges): a non-empty queue is carried, an
        # empty `[]` one is skipped (nothing to carry, so it is NOT counted as carried), and one v5 cannot read is set aside
        # byte for byte and named in convert's report. Listing all three as "carried" made quiet and convert disagree.
        fname="$(basename "$(dirname "${f}")")"
        qkind="$(jq -r 'if type == "array" then (if length == 0 then "empty" else "queue" end) else "odd" end' "${f}" 2>/dev/null)" || qkind=odd
        case "${qkind}" in
        queue) queued="${queued} ${fname}" ;;
        empty) emptyq="${emptyq} ${fname}" ;;
        *) oddq="${oddq} ${fname}" ;;
        esac
        continue
        ;;
      esac
      printf '%s\n' "${f}"
      found=1
    fi
  done
  if [ -n "${queued}" ]; then
    say "📝 queued agenda changes (not in flight; convert carries each queue into v5) for:${queued}"
    note_set QUEUED_AGENDA_CHANGES "${queued# }"
  fi
  if [ -n "${emptyq}" ]; then
    say "📝 empty agenda-change queue files (an empty list: nothing to carry; convert skips them and does not count them) for:${emptyq}"
  fi
  if [ -n "${oddq}" ]; then
    say "📝 agenda-change queues that are not a readable list (convert cannot carry them: it sets each aside byte for byte and names it in its report) for:${oddq}"
  fi
  if [ "${found}" = 1 ]; then
    say "⚠️ pending files (names above). Starting v4 for a minute so it can finish, then stopping it again"
    mark quiet-retry
    orig_env "${v4_fy}" daemon start || fail "'fy daemon start' failed"
    sleep 60
    orig_env "${v4_fy}" daemon stop || fail "'fy daemon stop' failed"
    if daemon_live; then fail "the retry could not prove v4 stopped (${DAEMON_WHY}); do not run backup"; fi
    (cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts stopped "${H}") || fail "the retry could not prove v4 stopped (daemon lock held or unreadable); do not run backup"
    say "⚠️ FOUND: something is pending (names above); the retry stopped v4 again"
    fail "pending files were found. The quiet window is NOT established: ask the owner again and rerun quiet (the whole phase). If the same files are listed again, stop and tell the owner"
  fi
  mark quiet
  say "✅ quiet: no pane wrote, the v4 daemon is stopped, nothing is pending"
  ;;

# ================================================================ backup
backup)
  H="$(note_get H)"
  B="$(note_get B)"
  if [ "${owner_yes}" != 1 ]; then left_behind "${B}" >&2; fi
  [ "${owner_yes}" = 1 ] || fail "tell the owner: 'I will move ${H} to ${B}; that folder is the backup and stays untouched until you delete it', then pass --owner-yes"
  has_mark quiet || fail "run quiet first"
  rehearsal_phase_guard "${H}"
  lease="$(note_get LEASE)"
  if [ -n "${lease}" ] && { [ -e "${lease}" ] || [ -L "${lease}" ]; }; then
    interrupted="$(cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts interrupted "${lease}" "${H}" "${B}")" || fail "cannot verify interrupted cutover; all entries kept"
    if [ -n "${interrupted}" ]; then
      if [ "$(note_get PANES)" != none ]; then
        [ -S "${interrupted}/tmux.sock" ] || unreadable "cannot find the interrupted home's tmux socket; all entries kept"
        quiet_check "${interrupted}/tmux.sock" || fail "interrupted home's panes could not be proven quiet; all entries kept"
      fi
      original_mode="$(note_get HOME_MODE)"
      (cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts restore "${lease}" "${B}" "${H}" "${original_mode:-700}") || fail "cannot restore interrupted cutover; all entries kept"
      fail "interrupted backup restored at ${H}; run preflight again with fresh notes before another backup"
    fi
  fi
  if has_mark backed-up && [ -d "${B}" ] && [ -f "${H}" ]; then
    say "✅ already backed up at ${B}"
    exit 0
  fi
  [ -d "${H}" ] || fail "no home at ${H}"
  [ ! -e "${B}" ] || fail "${B} already exists: refusing to overwrite a backup"
  # The quiet phase stopped the daemon; a daemon that is live or UNKNOWN now (restarted since, or never stopped) would keep running on a
  # home that moves under it. Nothing is moved: the quiet window no longer holds, so it is rebuilt from the start.
  if daemon_live; then fail "a daemon is running or may be (${DAEMON_WHY}): the quiet window no longer holds. Nothing was moved and nothing was written: stop that daemon yourself, run quiet again, then run backup again"; fi
  # The converter's dry run reads H read-only (v4 is stopped and quiet, so the converter accepts it) BEFORE anything moves: a
  # converter that would refuse or fail is found now, with nothing moved, not after the move.
  src="$(note_get SRC)"
  [ "$(git -C "${src}" rev-parse HEAD)" = "$(note_get COMMIT)" ] || fail "the converter checkout moved off the recorded commit. Nothing was moved. Run rollback --owner-yes if v4 must come back, then run preflight again from a fresh checkout"
  [ -z "$(git -C "${src}" status --porcelain)" ] || fail "the converter checkout has local changes. Nothing was moved: undo them, then run backup again"
  dry_report="$(dirname "${NOTES}")/v4-v5-dry-run-$(note_get STAMP).json"
  (cd "${CONVERTER_DIR}" && bun install --frozen-lockfile) || fail "bun install failed in ${CONVERTER_DIR}. Nothing was moved"
  # v4 owns an exclusive SQLite transaction on daemon.lock. Keep that same exclusion across BOTH phases, including
  # the dependency-install/restart race, dry pass, verified copy, rename and real conversion. flock is not sufficient.
  # Both exchanges must stay on H's filesystem even when the notes live on a different mount.
  lease="$(dirname "${H}")/v4-v5-lease-$(note_get STAMP)"
  (cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts start "${H}" "${lease}") || fail "cannot prove v4 stopped and exclusively locked; nothing was moved. Run quiet again"
  note_set LEASE "${lease}"
  trap '(cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts release "${lease}") >/dev/null 2>&1 || true' EXIT
  if daemon_live; then fail "a daemon restarted (${DAEMON_WHY}); nothing was moved. Run quiet again"; fi
  note_set HOME_MODE "$(stat -c '%a' "${H}" 2>/dev/null || stat -f '%Lp' "${H}")"
  say "🔨 converter dry run on ${H} (reads home; writes its report at ${dry_report}; nothing is moved yet)"
  mark dry-running
  status=0
  (cd "${CONVERTER_DIR}" && bun src/main.ts --from "${H}" --to "${B}.dry-target" --original-home "${H}" --cutover-lease "${lease}" --dry-run --report "${dry_report}") || status=$?
  case "${status}" in
  0) ;;
  3) echo "❌ the dry run says a step would not convert (exit 3): read the summary to the owner. NOTHING was moved and v4 is still stopped: run rollback --owner-yes (or fy daemon start with the v4 fy) to bring v4 back, and wait for a fixed converter" >&2 && exit 3 ;;
  2) echo "❌ the converter refused (exit 2): not a stopped 4.291.x or 4.296.x home, the v4 daemon holds its lock, or the target is not empty. NOTHING was moved" >&2 && exit 2 ;;
  *) fail "the converter dry run exited ${status}. Nothing was moved" ;;
  esac
  [ ! -e "${B}.dry-target" ] || fail "the dry run created ${B}.dry-target: that must never happen"
  mark dry-run-ok
  say "⚙️ making and verifying the independent recovery copy (counts, sizes and SHA-256 hashes)"
  (cd "${CONVERTER_DIR}" && bun src/recovery-copy.ts copy "${H}" "${B}.recovery") || fail "recovery copy failed; nothing was moved"
  note_set RECOVERY "${B}.recovery"
  [ ! -e "${B}" ] && [ ! -L "${B}" ] || fail "${B} appeared during backup; nothing was moved"
  # A chmod failure must happen while the original home is still in place.
  chmod 700 "${H}" || fail "chmod 700 ${H} failed; nothing was moved"
  mark backing-up
  # The keeper atomically swaps H with a prepared blocking file, then publishes the displaced home at B.
  # It restores H under the lock if a later step fails; H is never absent during backup.
  (cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts move "${lease}" "${B}" "${NOTES}") || fail "cutover exclusion was lost or the move failed; inspect the original home before retrying"
  trap - EXIT # The lease remains held until convert finishes or rollback releases it.
  say "✅ backed up: ${B} (mode 700). Send nothing to any ferret and type into no pane until v5 is started"
  ;;

# ================================================================ convert
convert)
  H="$(note_get H)"
  B="$(note_get B)"
  src="$(note_get SRC)"
  has_mark backed-up || fail "run backup first"
  rehearsal_phase_guard "${H}"
  [ "$(git -C "${src}" rev-parse HEAD)" = "$(note_get COMMIT)" ] || fail "the converter checkout moved off the recorded commit: run rollback --owner-yes, then preflight again from a fresh checkout"
  [ -z "$(git -C "${src}" status --porcelain)" ] || fail "the converter checkout has local changes"
  (cd "${CONVERTER_DIR}" && bun install --frozen-lockfile) || fail "bun install failed in ${CONVERTER_DIR}"
  has_mark dry-run-ok || fail "the converter dry run has not passed: run backup first (it dry-runs before anything moves)"
  lease="$(note_get LEASE)"
  [ -n "${lease}" ] || fail "no cutover lease recorded; roll back before trying again"
  (cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts check "${lease}" "${B}/daemon.lock") || fail "cutover exclusion was lost; roll back before trying again"
  # Exchange the placeholder for an already SQLite-locked empty target. A v4 restart at the ORIGINAL path is
  # refused both between phases (a regular file) and during conversion (the actual v4 lock).
  (cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts prepare "${lease}" "${B}") || fail "cannot reserve the new home under the cutover lock; roll back before trying again"

  say "🔨 converter real run"
  mark converting
  status=0
  (cd "${CONVERTER_DIR}" && bun src/main.ts --from "${B}" --to "${H}" --original-home "${H}" --cutover-lease "${lease}") || status=$?
  case "${status}" in
  0) ;;
  3) echo "❌ the conversion did not finish (exit 3): there is no home.json, v5 refuses it by design. Roll back, or wait for a fixed converter" >&2 && exit 3 ;;
  2) echo "❌ the converter refused (exit 2)" >&2 && exit 2 ;;
  *) fail "the converter exited ${status}" ;;
  esac
  [ -f "${H}/home.json" ] || fail "exit 0 but ${H}/home.json is missing"
  mark converted
  (cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts release "${lease}") || fail "converted but could not release cutover lease"
  say "✅ converted; report at ${H}.conversion-report.json (show the owner the summary above)"
  ;;

# ================================================================ install
install)
  H="$(note_get H)"
  B="$(note_get B)"
  kind="$(note_get KIND)"
  tag="$(note_get TAG)"
  has_mark converted || fail "run convert first"
  rehearsal_phase_guard "${H}"
  mark installing-v5

  if [ -n "${rehearsal_build}" ]; then
    # REHEARSAL ONLY: a pre-release build in a sandbox. Never for a real home.
    [ "${MIGRATE_REHEARSAL:-}" = 1 ] || fail "--rehearsal-build needs MIGRATE_REHEARSAL=1. It is for rehearsing the migration in a sandbox; the owner's real switch runs only from a released 5.0"
    rehearsal_refuse "${H}"
    [ -x "${rehearsal_build}/fy" ] && [ -x "${rehearsal_build}/fyd" ] || fail "${rehearsal_build} must hold executable fy and fyd"
    say "⚠️ REHEARSAL BUILD: the app origin of this build is the PREVIEW (ferretry-v5.pages.dev), not the production app, so paired devices and passkeys from the real app do NOT carry over. This mode is never for a real home."
    note_set REHEARSAL_BUILD "${rehearsal_build}"
    note_set PKG_BEFORE rehearsal
    for p in fy fyd; do unquarantine "${rehearsal_build}/${p}"; done
    mark installed-v5
  else
    [ -n "${tag}" ] || fail "no released tag was recorded (an untagged rehearsal checkout): use --rehearsal-build, or run the real switch from a released v5 tag"
    want="${tag#v}"
    case "${kind}" in
    homebrew)
      casks="$(brew list --cask)" || fail "'brew list --cask' failed"
      has_v4cask=0 && has_main=0
      grep -qx 'ferretry@4' <<<"${casks}" && has_v4cask=1
      grep -qx 'ferretry' <<<"${casks}" && has_main=1
      pkg_before=none
      if [ "${has_v4cask}" = 1 ]; then pkg_before=cask:ferretry@4; elif [ "${has_main}" = 1 ]; then pkg_before=cask:ferretry; fi
      note_set PKG_BEFORE "${pkg_before}"
      if [ "${has_v4cask}" = 1 ]; then
        brew uninstall --cask ferretry@4 || fail "brew uninstall --cask ferretry@4 failed"
        brew install --cask kirinnee/ferretry/ferretry || fail "brew install of the v5 cask failed (v4 is no longer installed: rollback installs ferretry@4)"
      elif [ "${has_main}" = 1 ]; then
        brew upgrade --cask ferretry || fail "brew upgrade --cask ferretry failed"
      else
        brew install --cask kirinnee/ferretry/ferretry || fail "brew install of the v5 cask failed"
      fi
      ;;
    nix-profile)
      profile="$(nix profile list)" || fail "'nix profile list' failed"
      # Entries print "Name:" (newer Nix) or "Index:" (older), then a flake URL line; the element is the one on github:kirinnee/ferretry.
      element="$(awk '/^(Name|Index):/ {el=$2} /[Ff]lake URL:/ && /github:kirinnee\/ferretry/ {print el; exit}' <<<"${profile}")"
      note_set PKG_BEFORE "nix:$([ -n "${element}" ] && echo present || echo absent)"
      if [ -n "${element}" ]; then nix profile remove "${element}" || fail "nix profile remove ${element} failed"; fi
      add=add
      nix profile add --help >/dev/null 2>&1 || add=install # a Nix too old to know `add` calls it `install`
      nix profile "${add}" "github:kirinnee/ferretry/${tag}" || fail "nix profile ${add} github:kirinnee/ferretry/${tag} failed (the element was removed: rollback installs v4)"
      ;;
    standalone)
      note_set PKG_BEFORE standalone
      aside="${B}-bin"
      skip_update=0
      if [ -e "${aside}" ]; then
        # A backup of the v4 programs exists: it is the only exact copy and is NEVER written again. Same bytes as now = nothing
        # was swapped yet; different bytes and fy already is the selected release = the swap happened, go on to the checks.
        swapped=0
        for p in fy fyd fyd-browser-worker; do
          [ -f "${aside}/${p}" ] || continue
          c="$(resolve "$(note_get ORIG_PATH)" "${p}")" || c=""
          if [ -z "${c}" ] || ! cmp -s "${c}" "${aside}/${p}"; then swapped=1; fi
        done
        if [ "${swapped}" = 1 ]; then
          now="$(v5_version "$(v5_fy)")" || now=""
          [ "${now}" = "${want}" ] || fail "the saved v4 programs in ${aside} are kept untouched, and the programs now on the PATH differ from them without being ${want}: install will not overwrite that backup. Run rollback, or restore by hand"
          say "📝 the swap to ${want} already happened; the v4 backup in ${aside} is untouched"
          skip_update=1
        else
          say "📝 the v4 backup in ${aside} already exists and matches the installed programs: kept untouched"
        fi
      else
        partial="${aside}.partial"
        rm -rf "${partial}"
        mkdir -p "${partial}"
        : >"${partial}/paths.txt"
        for p in fy fyd fyd-browser-worker; do
          c=""
          if found="$(resolve "$(note_get ORIG_PATH)" "${p}")"; then c="${found}"; fi # not found: handled below by name
          if [ -n "${c}" ]; then
            cp -p "${c}" "${partial}/${p}" || fail "cannot copy ${c} aside"
            printf '%s\n' "${c}" >>"${partial}/paths.txt"
          elif [ "${p}" = fyd-browser-worker ]; then say "📝 no fyd-browser-worker found (a very old install)"; else fail "${p} is missing: there would be no exact v4 to put back"; fi
        done
        mv "${partial}" "${aside}" || fail "cannot finish the v4 backup ${aside}"
        say "📝 v4 programs kept in ${aside}"
      fi
      if [ "${skip_update}" = 0 ]; then
        orig_env "$(note_get V4_FY)" daemon update --major --yes --to "${want}" || fail "'fy daemon update --major --yes --to ${want}' failed"
      fi
      ;;
    manual)
      note_set PKG_BEFORE manual
      say "📝 manual kind: install v${want} yourself (module repin, deb/rpm), then this phase only verifies it"
      ;;
    *) fail "unknown kind ${kind}" ;;
    esac
    mark installed-v5
  fi

  got="$(v5_version "$(v5_fy)")" || fail "the v5 fy prints no version"
  [[ ${got} =~ ^5\. ]] || fail "fy --version prints ${got}, not 5.x: v5 is not what 'fy' resolves to"
  if [ -z "${rehearsal_build}" ]; then
    [ "${got}" = "${tag#v}" ] || fail "fy is ${got} but the converter is ${tag}: they must match"
  fi
  fyd_got="$(v5_version "$(v5_fyd)")" || fail "the v5 fyd prints no version"
  [[ ${fyd_got} =~ ^5\. ]] || fail "fyd --version prints ${fyd_got}, not 5.x"
  if [ -z "${rehearsal_build}" ]; then
    [ "${fyd_got}" = "${tag#v}" ] || fail "fyd is ${fyd_got} but the converter is ${tag}: fy and fyd must both be the selected release"
  fi
  say "✅ v5 installed: fy ${got}, fyd ${fyd_got} (the daemon is NOT started)"
  ;;

# ================================================================ start
start)
  H="$(note_get H)"
  has_mark installed-v5 || fail "run install first"
  say "📝 checks that start nothing (FY_URL pinned to ${PIN_URL} for these calls only)"
  status=0
  fyd5_pinned --check >"${NOTES}.fyd-check.out" 2>&1 || status=$?
  grep_status=0
  grep '^!' "${NOTES}.fyd-check.out" || grep_status=$? # lines the owner must see; exit 1 (no such line) is normal
  [ "${grep_status}" -le 1 ] || fail "cannot read ${NOTES}.fyd-check.out"
  case "${status}" in
  0) ;;
  78) fail "fyd --check exit 78: refused home, or another fyd is serving (see ${NOTES}.fyd-check.out)" ;;
  69) fail "fyd --check exit 69: something else holds the daemon address" ;;
  *) fail "fyd --check exited ${status}" ;;
  esac
  [ -f "${H}/home.json" ] || fail "${H}/home.json is missing"

  entries="$(ls -A "${H}")" || unreadable "cannot list ${H}"
  while read -r entry; do
    case "${entry}" in
    home.json | config | state | run | logs | "") ;;
    fleet)
      # The converter writes v5 Runtimes' asset root, fleet/assets/**, in the new home: the installed skills (assets/skills/<name>/)
      # and the component assets a carried hook or setting names (assets/components/hooks/...). That is the ONLY thing allowed
      # under fleet/: anything else is named and stops, as any other entry does. Nothing is followed (find -P); fleet and assets
      # must be real folders, and every entry below must be a regular file or a folder (a link, FIFO, socket or device is never
      # written by the converter and v5 would read it as part of an asset). Relative patterns: the home path is never a glob.
      for d in fleet fleet/assets; do
        if [ -e "${H}/${d}" ] || [ -L "${H}/${d}" ]; then
          { [ -d "${H}/${d}" ] && [ ! -L "${H}/${d}" ]; } || fail "unexpected entry '${d}' in the new home ${H}: it is not a plain folder"
        fi
      done
      stray="$(cd "${H}" && find -P fleet -mindepth 1 ! -path fleet/assets ! -path 'fleet/assets/*' -print -quit)" || unreadable "cannot list ${H}/fleet"
      [ -z "${stray}" ] || fail "unexpected entry '${stray}' in the new home ${H}: only fleet/assets may be there"
      odd="$(cd "${H}" && find -P fleet -mindepth 1 ! -type f ! -type d -print -quit)" || unreadable "cannot list ${H}/fleet"
      [ -z "${odd}" ] || fail "unexpected entry '${odd}' in the new home ${H}: not a regular file or folder (a link, pipe, socket or device)"
      ;;
    *) fail "unexpected entry '${entry}' in the new home ${H}" ;;
    esac
  done <<<"${entries}"

  mark starting-v5
  status=0
  fy5 daemon start || status=$?
  if [ "${status}" -eq 0 ]; then
    ps_status=0
    fy5 ps -a --json >"${NOTES}.ps-after-start.json" || ps_status=$?
    if [ "${ps_status}" -eq 0 ] && jq -e 'type == "array"' "${NOTES}.ps-after-start.json" >/dev/null; then
      rm -f "${NOTES}.ps-after-start.json"
      # `fy config check` asks the daemon ("every file as the daemon holds it"), so it can only run now, unpinned, against the
      # daemon just started. starting-v5 is already written, so rollback stops this daemon if the check stops the run here.
      # A daemon that dies between the ps above and this call is started again by the check itself (any fy command starts
      # one); it cannot be pinned, and starting-v5 still covers rollback.
      status=0
      fy5 config check --json >"${NOTES}.config-check.out" 2>"${NOTES}.config-check.err" || status=$?
      if [ "${status}" -ne 0 ]; then
        # Expected only for a literal credential in a login file. The report is the JSON the check prints; it passes ONLY when
        # nothing waits for confirmation, there is at least one error, and EVERY error is in logins/ and carries one of the
        # kernel's raw-secret messages (packages/core/kernel/host/config/secrets.ts: RAW_SECRET_MESSAGE, RAW_SECRET_KEY_MESSAGE,
        # RAW_TEXT_SECRET_MESSAGE; a test pins these three strings). Anything else (schema, access, a held change, unreadable
        # output) is a stop. The messages name a path, never a value.
        credential_only=0
        jq -e --arg m1 'this looks like a raw secret (an API key or token)' \
          --arg m2 'a name in here looks like a raw secret (an API key or token)' \
          --arg m3 'this line looks like it holds a raw secret (an API key or token) — a comment or a tag counts' '
          (.pending | length) == 0
          and ([.issues[] | select(.severity == "error")] as $e
            | ($e | length) > 0
              and all($e[]; (.path | startswith("logins/")) and (.message | (endswith($m1) or endswith($m2) or . == $m3))))' \
          "${NOTES}.config-check.out" >/dev/null 2>&1 && credential_only=1
        if [ "${credential_only}" -ne 1 ]; then
          echo "❌ the v5 daemon IS running (rollback stops it)" >&2
          fail "fy config check failed for a reason other than only a literal credential (see ${NOTES}.config-check.out)"
        fi
        say "⚠️ fy config check names a literal credential in a login file (expected, repaired by the OWNER; path, line and message below)"
        jq -r '.issues[] | select(.severity == "error") | "\(.path):\(.line // 1) \(.message)"' "${NOTES}.config-check.out"
        mark credential-repair-pending
      else
        say "✅ fy config check ran against the v5 daemon and passed (no errors, nothing waiting for confirmation)"
      fi
      mark started-v5
      say "✅ v5 daemon started and answering"
      exit 0
    fi
    rm -f "${NOTES}.ps-after-start.json"
    echo "❌ the daemon was started but does not answer" >&2
  else
    echo "❌ 'fy daemon start' exited ${status}" >&2
  fi
  if daemon_live; then
    echo "❌ a daemon may still be running (${DAEMON_WHY}; it may be a half-started v5 daemon holding ${H}): rollback stops it" >&2
  else
    say "📝 proven: no daemon is running (${DAEMON_WHY}), so no v5 daemon owns ${H}"
  fi
  exit 1
  ;;

# ================================================================ verify
verify)
  H="$(note_get H)"
  base="$(note_get BASE)"
  has_mark started-v5 || fail "run start first"
  work="$(mktemp -d)"
  trap 'rm -rf "${work}"' EXIT
  rows="${work}/rows"
  : >"${rows}"
  bad=0
  row() {
    printf '%s\t%s\t%s\n' "$1" "$2" "$3" >>"${rows}"
    [ "$2" != FAIL ] || bad=1
  }

  # Ferrets: ids and parents exactly; callsign against v5 name; title against v5 title.
  if fy5 ps -a --json >"${work}/ps.json" && jq -e 'type == "array"' "${work}/ps.json" >/dev/null; then
    jq -r --slurpfile v4 "${base}/ferrets.json" '
      ($v4[0] | map({key: .id, value: .}) | from_entries) as $old
      | (map({key: .id, value: .}) | from_entries) as $new
      | [($old | keys[]) | select($new[.] == null)] as $missing
      | [($new | keys[]) | select($old[.] == null)] as $extra
      | [($old | keys[]) | select($new[.] != null and (($new[.].parent // null) != $old[.].parent))] as $parent
      | [($old | keys[]) | select($new[.] != null and $old[.].callsign != null and $new[.].name != $old[.].callsign)] as $name
      | [($old | keys[]) | select($new[.] != null and $old[.].callsign != null and $new[.].name != $old[.].callsign
          and $new[.].name != $old[.].title and $new[.].name != .)] as $namebad
      | [($old | keys[]) | select($new[.] != null and $old[.].callsign == null and $new[.].name != $old[.].title and $new[.].name != .)] as $legacybad
      | [($old | keys[]) | select($new[.] != null and $old[.].title != null and ($new[.].title // null) != $old[.].title)] as $title
      | ["ferret ids", (if ($missing | length) + ($extra | length) == 0 then "OK" else "FAIL" end), "\($old | length) in v4, \($new | length) in v5, missing \($missing | length), extra \($extra | length)"],
        ["parents", (if ($parent | length) == 0 then "OK" else "FAIL" end), "\($parent | length) differ"],
        ["callsigns (v4 callsign = v5 name)", (if ($namebad | length) + ($legacybad | length) == 0 then (if ($name | length) == 0 then "OK" else "REVIEW" end) else "FAIL" end), "\($name | length) use the converter fallback (title or id), \($namebad | length) + \($legacybad | length) unexplained"],
        ["titles (v4 title = v5 title)", (if ($title | length) == 0 then "OK" else "REVIEW" end), "\($title | length) differ (an invalid or placeholder title is dropped by the converter)"]
      | @tsv' "${work}/ps.json" >>"${rows}"
    grep -q $'\tFAIL\t' "${rows}" && bad=1
  else
    row "ferrets" FAIL "v5 'fy ps -a --json' failed or is not a list"
  fi

  # Live panes, by session. Each baseline pane is still there, OR v5 restarted its ferret (M3: the converter queues a restart
  # for every ferret in its v4 pane, and a restart ends the old harness and starts it again in a NEW pane of the same
  # session): then the session has a pane again and the ferret's v5 history says `session.restarted`. A restart that
  # failed (`session.restart_gave_up`, the last restart event in that history) is a FAIL whatever the pane shows. A restart
  # that was BLOCKED (`session.restart_blocked`: its runtime cannot start, a login that needs sign-in) left the old v4
  # harness running untouched and is still queued: a REVIEW naming the login (from `fy ps`), never a FAIL, because v5 goes
  # on trying and restarts it once the owner signs that login in. The owner of a pane comes from the baseline's
  # terminal-pane.json map; the history is read for event TYPES only (and, for an exit, its status).
  # A restarted ferret whose agent then ended cleanly (exit status 0, or the done marker) has no pane because it is
  # finished: a REVIEW, not a missing pane. A crash or a vanished pane after the restart stays a FAIL.
  if [ "$(note_get PANES)" = none ]; then
    row "panes" "SKIP" "no live ferret at baseline"
  else
    psock="${H}/state/terminals/tmux.sock"
    # A pane whose agent ENDED stays listed (v5 sets remain-on-exit, so `pane_dead` is 1): only a LIVE row is a pane that is
    # still there or was restarted. When the last pane is removed the private tmux server exits and answers "no server running"
    # (or cannot connect to its removed socket): that is no live panes, so the ferrets' exit history decides. Any other read
    # error is still a FAIL.
    panes_ok=0
    if panes="$(tmux -S "${psock}" list-panes -a -F '#{session_name} #{pane_id} #{pane_dead}' 2>"${work}/tmux.err")"; then
      panes_ok=1
    elif grep -qE 'no server running|error connecting to .*\(No such file or directory\)' "${work}/tmux.err"; then
      panes_ok=1
      panes=""
    fi
    if [ "${panes_ok}" = 1 ]; then
      awk '$3 != 1 {print $1, $2}' <<<"${panes}" | sort >"${work}/panes.now"
      # The last restart event in a ferret's v5 history: restarted, gave_up, blocked, none, or unreadable.
      restart_of() {
        local file="${H}/state/ferrets/$1/history.jsonl" last
        [ -f "${file}" ] || {
          echo none
          return 0
        }
        last="$(jq -r 'select(.type == "session.restarted" or .type == "session.restart_gave_up" or .type == "session.restart_blocked") | .type' "${file}" 2>/dev/null)" || {
          echo unreadable
          return 0
        }
        case "$(tail -n 1 <<<"${last}")" in
        session.restarted) echo restarted ;;
        session.restart_gave_up) echo gave_up ;;
        session.restart_blocked) echo blocked ;;
        *) echo none ;;
        esac
      }
      # The login a blocked ferret waits on, as `fy ps` names it (its runtime when it names no login).
      login_of() {
        jq -r --arg id "$1" 'first(.[]? | select(.id == $id) | .login // .runtime) // empty' "${work}/ps.json" 2>/dev/null || true
      }
      # Whether the agent v5 restarted then ended cleanly, so its pane is gone because the work is done: the LAST event that
      # says how the session stands is `session.completed` or a `session.exited` with status `stopped` (exit status 0; a
      # crash, a signal or a vanished pane is `failed`), and nothing started or resumed it again after.
      ended_clean() {
        local file="${H}/state/ferrets/$1/history.jsonl"
        [ -f "${file}" ] || return 1
        jq -rs '[.[] | select(.type | IN("session.restarted", "session.resumed", "session.exited", "session.stopped", "session.completed", "session.failed"))]
          | last | (.type == "session.completed" or (.type == "session.exited" and .data.status == "stopped"))' "${file}" 2>/dev/null | grep -qx true
      }
      kept=0 restarted=0 missing=0 blocked_n=0 exited_n=0 gave_up="" blocked="" exited="" signins=""
      while read -r session pane; do
        [ -n "${session}" ] || continue
        owner="$(awk -F'\t' -v p="${pane}" '$3 == p {print $1; exit}' "${base}/pane-owners.tsv")"
        how=none
        if [ -n "${owner}" ]; then how="$(restart_of "${owner}")"; fi
        if [ "${how}" = gave_up ]; then
          gave_up="${gave_up}${gave_up:+, }${owner}"
        elif [ "${how}" = blocked ] && grep -qxF "${session} ${pane}" "${work}/panes.now"; then
          login="$(login_of "${owner}")"
          blocked_n=$((blocked_n + 1))
          blocked="${blocked}${blocked:+, }${owner} (still on v4 until ${login:-its login} is signed in)"
          signin="fy login signin ${login}"
          [ -n "${login}" ] || signin="fy login ls (to find its login)"
          case "; ${signins}; " in *"; ${signin}; "*) ;; *) signins="${signins}${signins:+; }${signin}" ;; esac
        elif grep -qxF "${session} ${pane}" "${work}/panes.now"; then
          kept=$((kept + 1))
        elif [ "${how}" = restarted ] && awk -v s="${session}" '$1 == s {found = 1} END {exit !found}' "${work}/panes.now"; then
          restarted=$((restarted + 1))
        elif [ "${how}" = restarted ] && ended_clean "${owner}"; then
          exited_n=$((exited_n + 1))
          exited="${exited}${exited:+, }${owner}"
        else
          missing=$((missing + 1))
        fi
      done <"${base}/panes.txt"
      if [ -n "${gave_up}" ]; then
        row "panes" FAIL "v5 could not restart: ${gave_up} (its history says session.restart_gave_up with the reason: show the owner)"
      elif [ "${missing}" -gt 0 ]; then
        row "panes" FAIL "${missing} baseline panes missing (not restarted by v5 either)"
      elif [ -n "${blocked}" ]; then
        tail_note=""
        [ -z "${exited}" ] || tail_note=". Already finished: ${exited} exited cleanly after v5 restarted it (${exited_n} ended, not lost)"
        row "panes" REVIEW "$((kept + blocked_n)) baseline panes still present (${blocked_n} not restarted yet: ${blocked}), ${restarted} restarted by v5 in a new pane. Sign each in (${signins}) and v5 restarts them by itself${tail_note}"
      elif [ -n "${exited}" ]; then
        row "panes" REVIEW "${exited} exited cleanly after v5 restarted it (its history says session.exited with exit status 0, or session.completed): the work is done, not lost. ${kept} baseline panes still present, ${restarted} restarted by v5 in a new pane"
      else
        row "panes" OK "${kept} baseline panes still present, ${restarted} restarted by v5 in a new pane"
      fi
    else
      row "panes" FAIL "tmux could not be read at ${psock}"
    fi
  fi

  # Board and Agenda are OFF in 5.0 on purpose (`work` in config/plugins.yaml; owner rule 2026-11-22: they stay off until the loops
  # redesign), so `fy board` answers exit 69 "turned off". That is not a failure, and nothing here may read the data through a surface
  # that is off: the carried files are counted instead (the card ids against the v4 baseline, the agenda items against v4's files).
  board_rc=0
  fy5 board --project all --state open --all --json >/dev/null 2>&1 || board_rc=$?
  if [ "${board_rc}" = 69 ]; then
    : >"${work}/cards.v4"
    for s in open closed dropped; do jq -r '.cards[].id' "${base}/board-${s}.json" >>"${work}/cards.v4" || fail "cannot read the baseline board (${s})"; done
    sort -o "${work}/cards.v4" "${work}/cards.v4"
    # Each carried card is read through the schema the Board itself reads with (a file that only has an id was not kept).
    : >"${work}/cards.v5"
    cards_bad=""
    # Judged by the helper's EXIT STATUS (any nonzero, signals included): stderr is only the detail, so a silent exit 1 or a SIGKILL fails too.
    cards_rc=0
    (cd "${CONVERTER_DIR}" && bun src/verify-cards.ts "${H}/state/board/cards") >"${work}/cards.v5" 2>"${work}/cards.err" || cards_rc=$?
    if [ "${cards_rc}" != 0 ]; then
      cards_bad="$(head -n 1 "${work}/cards.err")"
      [ -n "${cards_bad}" ] || cards_bad="the card check exited ${cards_rc} without saying why"
    fi
    sort -o "${work}/cards.v5" "${work}/cards.v5"
    cards_n="$(wc -l <"${work}/cards.v4" | tr -d ' ')"
    if [ -n "${cards_bad}" ]; then
      row "cards (Board is off in 5.0)" FAIL "a carried card cannot be read: ${cards_bad}"
    elif cmp -s "${work}/cards.v4" "${work}/cards.v5"; then
      cards_ok=1
      row "cards (Board is off in 5.0)" OK "${cards_n} cards carried, same ids (id-list hash $(sha256_of "${work}/cards.v4"))"
    else
      row "cards (Board is off in 5.0)" FAIL "carried card ids differ from the baseline (${cards_n} in v4, $(wc -l <"${work}/cards.v5" | tr -d ' ') in v5)"
    fi
    # Agenda items, keyed by ferret and item id, from v4's own files: every one must be in the carried ledgers (v5 may add its own).
    # v4 (and the converter) read a folder's agenda.json, and only when it has none its older name attention.json: never both.
    : >"${work}/agenda.v4"
    for d in "$(note_get B)"/state/sessions/* "$(note_get B)"/state/machine-agenda; do
      f="${d}/agenda.json"
      [ -e "${f}" ] || f="${d}/attention.json"
      [ -e "${f}" ] || continue
      jq -r --arg ferret "$(basename "$(dirname "${f}")")" '.entries[]? | "\($ferret)/\(.item.id // .id)"' "${f}" >>"${work}/agenda.v4" || fail "cannot read the v4 agenda ${f}"
    done
    sort -o "${work}/agenda.v4" "${work}/agenda.v4"
    : >"${work}/agenda.v5"
    for f in "${H}"/state/asks/ferrets/*/agenda.json; do
      [ -e "${f}" ] || continue
      jq -r --arg ferret "$(basename "$(dirname "${f}")")" '.entries[]? | "\($ferret)/\(.item.id // .id)"' "${f}" >>"${work}/agenda.v5" || fail "cannot read the carried agenda ${f}"
    done
    sort -o "${work}/agenda.v5" "${work}/agenda.v5"
    agenda_n="$(wc -l <"${work}/agenda.v4" | tr -d ' ')"
    if [ -z "$(comm -23 "${work}/agenda.v4" "${work}/agenda.v5")" ]; then
      agenda_ok=1
      row "agenda items (Agenda is off in 5.0)" OK "${agenda_n} items carried (id-list hash $(sha256_of "${work}/agenda.v4"))"
    else
      row "agenda items (Agenda is off in 5.0)" FAIL "$(comm -23 "${work}/agenda.v4" "${work}/agenda.v5" | wc -l | tr -d ' ') of ${agenda_n} v4 agenda items are not in the carried ledgers"
    fi
    [ "${cards_ok:-0}" = 1 ] && [ "${agenda_ok:-0}" = 1 ] &&
      board_note="Your ${cards_n} cards and ${agenda_n} agenda items were kept. Board and Agenda are off in 5.0 for now; open questions from ferrets appear under Waiting on you."
  else
    # Board: ids exactly (FAIL), lanes shown to the owner (REVIEW).
    for s in open closed dropped; do
      if fy5 board --project all --state "${s}" --all --json >"${work}/board-${s}.raw" && jq -S '{truncated: (.nextCursor != null), cards: ([.cards[] | {id, laneId}] | sort_by(.id))}' "${work}/board-${s}.raw" >"${work}/board-${s}.json"; then
        if [ "$(jq -c '[.cards[].id]' "${base}/board-${s}.json")" != "$(jq -c '[.cards[].id]' "${work}/board-${s}.json")" ] || [ "$(jq -r '.truncated' "${work}/board-${s}.json")" != false ]; then
          row "board ${s}: task ids" FAIL "differ from the baseline (or the board is truncated)"
        elif [ "$(jq -c '.cards' "${base}/board-${s}.json")" != "$(jq -c '.cards' "${work}/board-${s}.json")" ]; then
          row "board ${s}: task ids" OK "$(jq '.cards | length' "${base}/board-${s}.json") tasks"
          row "board ${s}: lanes" REVIEW "some tasks sit in another lane: show the owner, who decides"
        else
          row "board ${s}" OK "$(jq '.cards | length' "${base}/board-${s}.json") tasks, same lanes"
        fi
      else
        row "board ${s}" FAIL "v5 'fy board --state ${s}' failed"
      fi
    done
  fi

  # Logins by name and secrets by NAME (never a value).
  : >"${work}/logins.raw"
  for f in "${H}"/config/logins/*.yaml; do
    [ -e "${f}" ] || continue
    basename "${f}" .yaml >>"${work}/logins.raw"
  done
  sort "${work}/logins.raw" >"${work}/logins.txt"
  if cmp -s "${base}/logins.txt" "${work}/logins.txt"; then row "logins" OK "$(wc -l <"${base}/logins.txt" | tr -d ' ') login files, same names"; else row "logins" FAIL "login names differ from the baseline"; fi
  # The listing stays in memory. v5 answers a damaged store with health "damaged" and no names, so an empty list proves nothing:
  # only a well-formed listing with health "ready" is compared (a zero-name baseline included).
  if secret_listing="$(fy5 secret ls --json)" && jq -e '.health == "ready" and (.secrets | type) == "array"' <<<"${secret_listing}" >/dev/null && jq -r '[.secrets[].name] | sort | .[]' <<<"${secret_listing}" >"${work}/secrets.txt"; then
    # Names the converter added (LOGIN_<ID>_<VAR>) are expected on top of the baseline; none may be missing.
    missing="$(comm -23 "${base}/secrets.txt" "${work}/secrets.txt")"
    if [ -z "${missing}" ]; then row "secret names" OK "$(wc -l <"${base}/secrets.txt" | tr -d ' ') baseline names present"; else row "secret names" FAIL "$(wc -l <<<"${missing}" | tr -d ' ') baseline names missing"; fi
  else
    row "secret names" FAIL "v5 'fy secret ls --json' failed, was unreadable, or says the store is not healthy"
  fi

  # The Claude connector, as v5's daemon has it in effect: the live grant count must be the same (Claude stays signed in); the switch is shown to the owner when it differs.
  if [ -f "${base}/connector.txt" ]; then
    read -r v4_on v4_grants <"${base}/connector.txt"
    # What is IN EFFECT, from v5's own daemon (the switch actually on, and the grants it holds): never the files. An edit
    # held at the move can leave `enabled: true` in config/connector.yaml while the daemon keeps the connector off.
    if connector_json="$(fy5 connector --json 2>/dev/null)" && jq -e '(.switchedOn | type) == "boolean" and (.grants | type) == "array"' <<<"${connector_json}" >/dev/null 2>&1; then
      v5_on="$(jq -r '.switchedOn' <<<"${connector_json}")"
      v5_grants="$(jq '[.grants[] | select(.revokedAt == null)] | length' <<<"${connector_json}")"
    else
      v5_on=unknown
      v5_grants=unreadable
    fi
    connector_json=""
    if [ "${v5_on}" = unknown ]; then
      row "claude connector" FAIL "v5 'fy connector --json' failed or was unreadable, so what is in effect is unknown: show the owner"
    elif [ "${v4_grants}" != "${v5_grants}" ]; then
      row "claude connector" FAIL "live grants: ${v4_grants} in v4, ${v5_grants} in v5 (Claude would have to sign in again)"
    elif [ "${v4_on}" != "${v5_on}" ]; then
      row "claude connector" REVIEW "switch: on=${v4_on} in v4, on=${v5_on} in v5 (the converter never carries a block v5 refuses, and a held edit keeps the switch off until the owner confirms it in the app); ${v5_grants} live grants in effect"
    else
      row "claude connector" OK "on=${v5_on}, ${v5_grants} live grants, as in v4"
    fi
  else
    row "claude connector" SKIP "no connector baseline (taken before this check existed)"
  fi

  # Asks: the owner's count against v5's list.
  if fy5 ask >"${work}/ask.out"; then
    # Exactly the empty form (one line, "no asks are waiting"), else one header line and one line per ask.
    if [ "$(wc -l <"${work}/ask.out" | tr -d ' ')" = 1 ] && grep -qxE 'no asks are waiting.*' "${work}/ask.out"; then listed=0; else listed=$(($(wc -l <"${work}/ask.out") - 1)); fi
    if [ "${listed}" = "$(note_get ASKS_OPEN)" ]; then row "asks" OK "${listed} open, as the owner counted"; else row "asks" REVIEW "v5 lists ${listed}, the owner counted $(note_get ASKS_OPEN): show the owner"; fi
  else
    row "asks" FAIL "v5 'fy ask' failed"
  fi

  if fy5 doctor >"${work}/doctor.out" 2>&1; then row "fy doctor" OK "clean"; else
    row "fy doctor" FAIL "see the output below"
    cat "${work}/doctor.out"
  fi

  say "📝 verify (compare with the baseline in ${base})"
  {
    printf 'CHECK\tRESULT\tDETAIL\n'
    cat "${rows}"
  } | awk -F'\t' '{printf "%-34s %-8s %s\n", $1, $2, $3}'
  [ -z "${board_note:-}" ] || say "📝 ${board_note}"
  grep -q $'\tREVIEW\t' "${rows}" && say "⚠️ REVIEW rows are not failures: show them to the owner, who decides."
  # A ferret whose restart is blocked on a login runs on in its v4 harness: the one thing to do is said on its own line.
  [ -z "${signins:-}" ] || say "🔑 Some running ferrets are still on v4 until a login is signed in: ${signins}. Nothing was stopped; v5 restarts each by itself (within about 2 minutes) once its login is signed in."
  [ "${bad}" = 0 ] || fail "verify found a difference (FAIL rows above): stop, tell the owner, offer the rollback"
  mark verified
  left_behind "$(note_get B)"
  # Opening a card needs Board: with it off (fy board exited 69) there is no card to open, so the check is not asked for.
  open_card="open one task with history, "
  [ "${board_rc}" != 69 ] || open_card=""
  say "✅ verify: no FAIL row. By eye, with the owner: message one running ferret, resume one stopped ferret, ${open_card}reload the app on a phone"
  ;;

# ================================================================ rollback
rollback)
  H="$(note_get H)"
  B="$(note_get B)"
  kind="$(note_get KIND)"
  stamp="$(note_get STAMP)"
  base="$(note_get BASE)"
  v4_version="$(note_get V4_VERSION)"
  [ "${owner_yes}" = 1 ] || fail "tell the owner what a rollback costs: v4 returns exactly as it was at the backup; anything done in v5 since the start (messages, tasks, asks, new ferrets, new secrets) stays whole in ${H}-v5-failed-${stamp} and is not in v4. With their yes pass --owner-yes"
  lease="$(note_get LEASE)"
  interrupted=""
  if [ -n "${lease}" ] && { [ -e "${lease}" ] || [ -L "${lease}" ]; }; then
    interrupted="$(cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts interrupted "${lease}" "${H}" "${B}")" || fail "cannot verify interrupted cutover; all entries kept"
  fi
  mark rolling-back

  # 1. Quiet first, then the daemon. The panes of the harnesses run in tmux whether or not any daemon does, so a quiet
  # window is established for every expected live pane EVERY time (a crashed or absent daemon is not an idle harness), and
  # nothing is moved until it is. Which daemon a live fyd is comes from the RECORDED state, never from the fy now on PATH.
  want_quiet=1
  if [ "$(note_get PANES)" = none ]; then want_quiet=0; fi
  rb_sock=""
  for cand in "${H}/state/terminals/tmux.sock" "${B}/tmux.sock" "${H}/tmux.sock" "${interrupted:+${interrupted}/tmux.sock}"; do
    if [ -S "${cand}" ] && [ -z "${rb_sock}" ]; then rb_sock="${cand}"; fi
  done
  rb_quiet() { # $1 when: "before" or "after" the daemon stop
    [ "${want_quiet}" = 1 ] || return 0
    if [ -z "${rb_sock}" ]; then
      # Live panes were expected (the baseline recorded them). A socket that cannot be found does not prove they are gone:
      # the tmux server and the harnesses may run on. Unknown is a stop, never a success.
      unreadable "no tmux socket was found at ${H} or ${B} or the journalled interrupted home (${1}), but the baseline recorded live ferret panes: whether they still write is UNKNOWN, so nothing was moved. Find the tmux server (the owner checks that no ferret pane is alive), then run rollback again"
    fi
    local qs=0
    quiet_check "${rb_sock}" || qs=$?
    case "${qs}" in
    0) say "📝 quiet ${1}: no pane wrote for 60 s" ;;
    1) fail "no quiet point ${1} (a pane kept writing): the owner messages no ferret and types into no pane; nothing was moved; run rollback again" ;;
    *) unreadable "tmux could not be read at ${rb_sock} (${1}): nothing was moved, because pane activity cannot be proven quiet" ;;
    esac
  }
  last_daemon="$(grep -E '^# (starting-v5|started-v5|v4-daemon-started)$' "${NOTES}" | tail -n 1)" || last_daemon=""
  if daemon_live; then
    case "${last_daemon}" in
    "# starting-v5" | "# started-v5")
      # The recorded state says the last daemon this script launched is v5. Only a v5 fy can stop it; without one, nothing is moved.
      ver=""
      if fy_try="$(v5_fy)" && out="$(v5_version "${fy_try}")"; then ver="${out}"; fi # fy absent or silent: not v5, refused below
      [[ ${ver} =~ ^5\. ]] || fail "a daemon is running (${DAEMON_WHY}) and the notes say it is the v5 daemon, but fy (${ver:-not found}) is not v5, so it cannot be stopped safely here. Nothing was moved: stop that daemon yourself, or bring the v5 programs back, then run rollback again"
      say "⚙️ a daemon is running (${DAEMON_WHY}); the notes say it is the v5 daemon: reaching a quiet point, then stopping it (panes keep running)"
      rb_quiet before
      fy5 daemon stop || fail "'fy daemon stop' failed for the v5 daemon (${DAEMON_WHY}): nothing was moved; stop it yourself, then run rollback again"
      rb_quiet after
      if daemon_live; then fail "a daemon is still running after 'fy daemon stop' (${DAEMON_WHY}): it cannot be proven that no v5 daemon owns ${H}. Nothing was moved: stop it yourself, tell the owner, then run rollback again"; fi
      say "📝 proven: no daemon is running (${DAEMON_WHY})"
      ;;
    *)
      # The notes record no v5 launch, but a live or UNKNOWN daemon is never "left alone": a missing marker cannot show which
      # version runs or that it has let go of ${H}. Stop it the documented way with the fy that matches an installed version,
      # or refuse BEFORE any move. v4 programs first (the notes say the last daemon launched was v4), else v5 programs.
      stop_with=""
      stop_fy="$(resolve "$(note_get ORIG_PATH)" fy)" || stop_fy=""
      if [ -n "${stop_fy}" ] && out="$(v4_version_of "${stop_fy}")" && [[ ${out} =~ ${V4_LINE_RE} ]]; then
        stop_with=v4
      elif stop_fy="$(v5_fy)" && out="$(v5_version "${stop_fy}")" && [[ ${out} =~ ^5\. ]]; then
        stop_with=v5
      fi
      [ -n "${stop_with}" ] || fail "a daemon is running or may be (${DAEMON_WHY}), and fy here is neither v4 (4.291.x or 4.296.x) nor v5, so the right way to stop it cannot be chosen. Nothing was moved and nothing was written: stop that daemon yourself, then run rollback again"
      say "⚙️ a daemon is running or may be (${DAEMON_WHY}); the notes record no v5 launch, but that does not show it is v4: reaching a quiet point, then stopping it with the ${stop_with} fy (panes keep running)"
      rb_quiet before
      stop_ok=0
      if [ "${stop_with}" = v4 ]; then fy4 daemon stop || stop_ok=$?; else fy5 daemon stop || stop_ok=$?; fi
      [ "${stop_ok}" -eq 0 ] || fail "'fy daemon stop' failed for the daemon that is running or may be (${DAEMON_WHY}): nothing was moved and nothing was written; stop it yourself, then run rollback again"
      rb_quiet after
      if daemon_live; then fail "a daemon is still running or may be after 'fy daemon stop' (${DAEMON_WHY}): it cannot be proven that none owns ${H}. Nothing was moved and nothing was written: stop it yourself, tell the owner, then run rollback again"; fi
      say "📝 proven: no daemon is running (${DAEMON_WHY})"
      ;;
    esac
  else
    say "📝 proven: no daemon is running (${DAEMON_WHY})"
    rb_quiet before
  fi

  # The states the converter treats as "not running" (steps/ferrets.ts). One list for every rule below.
  stopped_state() {
    case "$1" in stopped | completed | failed | stalled | interrupted) return 0 ;; esac
    return 1
  }

  # 1b. Close the panes v5 started, and ONLY those it provably started. The daemon's stop leaves every pane running, so
  # without this they outlive the rollback as orphans. Closing is destructive (a harness and its unsaved work), so it fails
  # CLOSED: any doubt means nothing is closed, it is said out loud, and the rollback goes on (v4 coming back matters more).
  #   - the baseline (pane-owners.tsv and panes.txt) must be a readable, non-empty regular file each: an empty or missing
  #     baseline cannot say what v4 owned, so it is never read as "v4 owned nothing";
  #   - the server must be v5's own: ${H}/state/terminals/tmux.sock is a real socket (not a symlink), owned by this user,
  #     in a folder that really is ${H}/state/terminals (no symlinked state/ or terminals/);
  #   - a session is closed only when it is named fy-<id>, <id> is a ferret in v5's registry (${H}/state/ferrets/<id>, a real
  #     folder) and the baseline does not name it. Anything else is left alone and named: a name prefix alone proves nothing.
  if has_mark starting-v5 || has_mark started-v5; then
    v5_sock="${H}/state/terminals/tmux.sock"
    v5_skip=""
    for bf in "${base}/pane-owners.tsv" "${base}/panes.txt"; do
      { [ -f "${bf}" ] && [ -r "${bf}" ] && [ -s "${bf}" ]; } || v5_skip="the baseline ${bf} is missing, empty or unreadable, so what v4 owned is unknown"
    done
    if [ -z "${v5_skip}" ]; then
      if [ ! -e "${v5_sock}" ] && [ ! -L "${v5_sock}" ]; then
        v5_skip="no v5 tmux socket at ${v5_sock}"
      elif [ -L "${v5_sock}" ] || [ ! -S "${v5_sock}" ] || [ ! -O "${v5_sock}" ]; then
        v5_skip="${v5_sock} is not v5's own socket file (a symlink, not a socket, or not owned by this user)"
      elif [ "$(cd -P "${H}/state/terminals" 2>/dev/null && pwd)" != "$(cd -P "${H}" 2>/dev/null && pwd)/state/terminals" ]; then
        v5_skip="${v5_sock} is not inside ${H}/state/terminals (a symlinked folder)"
      fi
    fi
    if [ -n "${v5_skip}" ]; then
      case "${v5_skip}" in
      "no v5 tmux socket"*) ;; # nothing was started on a socket: nothing to say beyond the line below
      *) say "⚠️ v5's panes were NOT closed: ${v5_skip}. The owner checks 'tmux -S ${v5_sock} ls' by hand" ;;
      esac
    elif v5_panes="$(tmux -S "${v5_sock}" list-panes -a -F '#{session_name} #{pane_id}')"; then
      closed=0 kept_v4=0 close_failed="" unproven=""
      while read -r session _; do
        [ -n "${session}" ] || continue
        # v4 owned a session when the baseline listed a LIVE pane in it (panes.txt). A session only recorded in a ferret's
        # terminal-pane.json counts as v4's too, unless that ferret was stopped at the baseline: a stopped ferret's record
        # keeps its old session name, and a v5 resume reuses that name, so the record alone proves nothing. An awk or jq that
        # cannot read counts as "owned" (unknown is never permission to kill).
        owned="$(awk -v s="${session}" '$1 == s {f = 1} END {print f ? 1 : 0}' "${base}/panes.txt")" || owned=1
        if [ "${owned}" = 0 ]; then
          oid="$(awk -F'\t' -v s="${session}" '$2 == s {print $1; exit}' "${base}/pane-owners.tsv")" || oid="?"
          if [ "${oid}" = "?" ]; then
            owned=1
          elif [ -n "${oid}" ]; then
            ost="$(jq -r --arg id "${oid}" '[.[] | select(.id == $id) | .status // ""][0] // ""' "${base}/ferrets.json")" || ost="?"
            stopped_state "${ost}" || owned=1
          fi
        fi
        # A stopped-class (or unrecorded) session is still v4's when a live pane in it IS the pane the backup's own record
        # names for it: that ferret was relaunched under v4 after the baseline, and a reused name with a NEW pane is v5's.
        # A backup that cannot be read counts as "owned".
        if [ "${owned}" = 0 ]; then
          if [ ! -d "${B}/state/sessions" ]; then
            owned=1
          else
            for rec in "${B}"/state/sessions/*/terminal-pane.json; do
              [ -e "${rec}" ] || continue
              bpane="$(jq -r --arg s "${session}" 'select(.tmuxSession == $s) | .paneId // empty' "${rec}")" || {
                owned=1
                break
              }
              [ -n "${bpane}" ] || continue
              if awk -v s="${session}" -v p="${bpane}" '$1 == s && $2 == p {f = 1} END {exit !f}' <<<"${v5_panes}"; then
                owned=1
                break
              fi
            done
          fi
        fi
        fid="${session#fy-}"
        if [ "${owned}" != 0 ]; then
          kept_v4=$((kept_v4 + 1))
        elif [ "${fid}" = "${session}" ] || ! [[ ${fid} =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ ]] || [ -L "${H}/state/ferrets/${fid}" ] || [ ! -d "${H}/state/ferrets/${fid}" ]; then
          unproven="${unproven} ${session}"
        elif tmux -S "${v5_sock}" kill-session -t "=${session}"; then
          closed=$((closed + 1))
        else
          close_failed="${close_failed} ${session}"
        fi
      done < <(awk '{print $1}' <<<"${v5_panes}" | sort -u)
      say "📝 v5 panes: closed ${closed} tmux session(s) only v5 had (fy-<id> of a v5 ferret, no live pane at the baseline); ${kept_v4} session(s) the baseline names were not closed here: the ferrets v5 relaunched among them are handed back below, the rest were never touched"
      [ -z "${unproven}" ] || say "⚠️ left alone, not provably v5's (not fy-<id> of a v5 ferret):${unproven}"
      [ -z "${close_failed}" ] || say "⚠️ could not close:${close_failed}. They are v5's own panes: the owner closes them by hand (tmux -S ${v5_sock} kill-session -t <name>)"
    else
      say "⚠️ tmux could not be read at ${v5_sock}: v5's panes, if any, were not closed. The owner checks 'tmux -S ${v5_sock} ls' by hand"
    fi
  fi

  # 2. Homes. Only move H aside when the backup exists (otherwise H still IS the v4 home).
  if [ -d "${B}" ] || [ -n "${interrupted}" ]; then
    if [ -d "${H}" ]; then
      failed="${H}-v5-failed-${stamp}"
      [ ! -e "${failed}" ] || failed="${failed}-$$"
      mv "${H}" "${failed}" || fail "cannot move ${H} aside"
      chmod 700 "${failed}" || fail "chmod 700 ${failed} failed"
      note_set V5_FAILED_HOME "${failed}"
      say "📝 the v5 home was moved to ${failed} (nothing deleted; it holds copies of sealed files: the owner decides when to delete it)"
    fi
    lease="$(note_get LEASE)"
    original_mode="$(note_get HOME_MODE)"
    if [ -n "${lease}" ]; then
      (cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts restore "${lease}" "${B}" "${H}" "${original_mode:-700}") || fail "cannot restore backup: cutover placeholder changed or lock unavailable; nothing was removed"
      (cd "${CONVERTER_DIR}" && bun src/cutover-lease.ts release "${lease}") >/dev/null 2>&1 || true
    else
      (cd "${CONVERTER_DIR}" && bun src/recovery-copy.ts move "${B}" "${H}") || fail "cannot restore ${B} to ${H} without replacing a destination"
    fi
    if [ -n "${original_mode}" ]; then chmod "${original_mode}" "${H}" || fail "cannot restore original home mode"; fi
  elif [ -e "${H}" ] && [ -f "${H}/layout-version" ]; then
    say "📝 no backup folder and ${H} is still a v4 home: nothing moved"
  else
    fail "there is no backup at ${B} and ${H} is not a v4 home: tell the owner, nothing was changed"
  fi
  [ -f "${H}/layout-version" ] || fail "${H}/layout-version is missing: the home is not v4"
  say "✅ home restored at ${H}"

  # 2b. Which ferrets did v5 relaunch or resume, and what was each doing at the baseline? Only v5's own history can say the
  # first: the converter copies each ferret's v4 journal (state/sessions/<id>/events.jsonl) as the FIRST lines of its v5
  # history, so a session.restarted or session.resumed AFTER those lines was written by v5. The second is the baseline:
  #   handback = running at the baseline (a status that is not stopped/completed/failed) AND its pane was live then
  #   stoponly = stopped/completed/failed at the baseline (the owner resumed it in v5): v4 returns it STOPPED, as it was
  #   unknown  = anything else: left alone and named.
  # Worked out now, before a v4 daemon can append to the restored journal, and kept (a rerun reuses it). A ferret whose
  # history or journal cannot be read is not proven, so it is never touched.
  relaunch_file="${base}/v5-relaunched.txt"
  if [ ! -f "${relaunch_file}" ]; then
    v5_dir="$(note_get V5_FAILED_HOME)"
    : >"${relaunch_file}.tmp"
    if [ -n "${v5_dir}" ] && [ -d "${v5_dir}" ] && [ -s "${base}/ferrets.json" ]; then
      while read -r rid; do
        [[ ${rid} =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ ]] || continue
        hist="${v5_dir}/state/ferrets/${rid}/history.jsonl"
        { [ -f "${hist}" ] && [ ! -L "${hist}" ] && [ -r "${hist}" ]; } || continue
        v4ev="${H}/state/sessions/${rid}/events.jsonl"
        v4lines=0
        if [ -e "${v4ev}" ] || [ -L "${v4ev}" ]; then
          { [ -f "${v4ev}" ] && [ ! -L "${v4ev}" ] && [ -r "${v4ev}" ]; } || continue
          v4lines="$(grep -c '' "${v4ev}" || true)"
          [[ ${v4lines} =~ ^[0-9]+$ ]] || continue
        fi
        types="$(tail -n +$((v4lines + 1)) "${hist}" | jq -r 'select(.type == "session.restarted" or .type == "session.resumed") | .type')" || continue
        [ -n "${types}" ] || continue
        bstatus="$(jq -r --arg id "${rid}" '[.[] | select(.id == $id) | .status // ""][0] // ""' "${base}/ferrets.json")" || bstatus="?"
        cls=unknown
        case "${bstatus}" in
        "" | "?") ;;
        *)
          if stopped_state "${bstatus}"; then
            cls=stoponly
          else
            owner_row="$(awk -F'\t' -v i="${rid}" '$1 == i {print $2 " " $3; exit}' "${base}/pane-owners.tsv")" || owner_row=""
            if [ -n "${owner_row}" ] && grep -qxF "${owner_row}" "${base}/panes.txt"; then cls=handback; fi
          fi
          ;;
        esac
        echo "${rid} ${cls}" >>"${relaunch_file}.tmp"
      done < <(jq -r '.[].id' "${base}/ferrets.json")
    fi
    mv "${relaunch_file}.tmp" "${relaunch_file}"
  fi

  # 3. Programs, by recorded state. Skipped when v5 was never installed (v4 is still installed).
  if has_mark installing-v5; then
    case "$([ "$(note_get PKG_BEFORE)" = rehearsal ] && echo rehearsal || echo "${kind}")" in
    homebrew)
      casks="$(brew list --cask)" || fail "'brew list --cask' failed"
      has_v4cask=0 && has_main=0
      grep -qx 'ferretry@4' <<<"${casks}" && has_v4cask=1
      grep -qx 'ferretry' <<<"${casks}" && has_main=1
      if [ "${has_main}" = 1 ]; then brew uninstall --cask ferretry || fail "brew uninstall --cask ferretry failed"; fi
      if [ "${has_v4cask}" = 0 ]; then brew install --cask kirinnee/ferretry/ferretry@4 || fail "brew install --cask ferretry@4 failed"; fi
      ;;
    nix-profile)
      profile="$(nix profile list)" || fail "'nix profile list' failed"
      element="$(awk '/^(Name|Index):/ {el=$2} /[Ff]lake URL:/ && /github:kirinnee\/ferretry/ {print el; exit}' <<<"${profile}")"
      if [ -n "${element}" ] && ! grep -q "github:kirinnee/ferretry/v${v4_version}" <<<"${profile}"; then
        nix profile remove "${element}" || fail "nix profile remove ${element} failed"
        element=""
      fi
      if [ -z "${element}" ]; then
        add=add
        nix profile add --help >/dev/null 2>&1 || add=install
        nix profile "${add}" "github:kirinnee/ferretry/v${v4_version}" || fail "nix profile ${add} of v${v4_version} failed"
      fi
      ;;
    standalone)
      aside="${B}-bin"
      [ -x "${aside}/fy" ] && [ -x "${aside}/fyd" ] || fail "the v4 programs are not in ${aside}: there is no exact v4 to put back; tell the owner"
      for p in fy fyd fyd-browser-worker; do
        [ -f "${aside}/${p}" ] || continue
        target="$(grep "/${p}\$" "${aside}/paths.txt")" || fail "no recorded path for ${p}"
        cp -p "${aside}/${p}" "${target}" || fail "cannot restore ${target}"
      done
      ;;
    rehearsal) say "📝 a rehearsal build changed no installed package: nothing to restore" ;;
    manual | *)
      # The owner restores the v4 programs by hand; a rerun recognises it (fy AND fyd print 4.291.x or 4.296.x) and goes on.
      v4_back=0
      if got_fy="$(v4_version_of "$(resolve "$(note_get ORIG_PATH)" fy)" 2>/dev/null)" && got_fyd="$(v4_version_of "$(resolve "$(note_get ORIG_PATH)" fyd)" 2>/dev/null)" && [[ ${got_fy} =~ ${V4_LINE_RE} ]] && [[ ${got_fyd} =~ ${V4_LINE_RE} ]]; then v4_back=1; fi
      [ "${v4_back}" = 1 ] || fail "restore the v4 programs (4.291.10 or later, or 4.296.x) by hand, the way this machine installs Ferretry, then run rollback again (the homes are already restored)"
      say "📝 the v4 programs are back (fy ${got_fy}, fyd ${got_fyd}): going on"
      ;;
    esac
  else
    say "📝 v5 was never installed: v4 is still installed"
  fi

  # 4. v4 again: ORIGINAL PATH and FY_URL exactly as recorded (never the shell's current ones).
  got="$(fy4 --version)" || fail "fy does not run with the recorded PATH"
  [[ ${got} =~ 4\.(291|296)\.[0-9]+ ]] || fail "fy --version prints '${got}', not 4.291.x or 4.296.x: the v4 programs are not back"
  fy4 daemon start || fail "'fy daemon start' failed: if it says v4 is already running, run 'fy daemon restart'"
  mark v4-daemon-started

  nfer=0
  if [ -s "${base}/ferrets.json" ]; then nfer="$(jq 'length' "${base}/ferrets.json")" || nfer=0; fi
  hb_ids="$(awk '$2 == "handback" {printf "%s ", $1}' "${relaunch_file}")"
  so_ids="$(awk '$2 == "stoponly" {printf "%s ", $1}' "${relaunch_file}")"
  un_ids="$(awk '$2 == "unknown" {printf "%s ", $1}' "${relaunch_file}")"
  hb_ids="${hb_ids% }" so_ids="${so_ids% }" un_ids="${un_ids% }"
  n_hb=0 n_so=0 n_fail=0 done_hb="" done_so=""
  relaunch_failed=""
  if [ "${nfer}" = 0 ]; then
    say "📝 no ferret at the baseline: nothing to hand back to v4"
  elif ! { has_mark starting-v5 || has_mark started-v5; }; then
    say "📝 v5 never started: the baseline ferrets keep their v4 state, nothing to hand back"
  elif [ ! -s "${relaunch_file}" ]; then
    say "📝 v5's history shows it relaunched or resumed none of the ${nfer} baseline ferret(s): none is touched"
    [ "${restart_ferrets}" != 1 ] || say "📝 rollback --restart: handed back 0, stopped as at the baseline 0, left alone ${nfer}, failed 0 (of ${nfer} baseline ferrets)"
  elif [ "${restart_ferrets}" != 1 ]; then
    [ -z "${hb_ids}" ] || say "⚠️ v5 relaunched these ferrets, which were running at the baseline: ${hb_ids}. They still run v5-launched harnesses under v4."
    [ -z "${so_ids}" ] || say "⚠️ v5 resumed these ferrets, which were STOPPED at the baseline: ${so_ids}. v4 returns them stopped (a v5 session may still be running)."
    [ -z "${un_ids}" ] || say "⚠️ v5 relaunched these ferrets but the baseline cannot say whether they were running: ${un_ids}. They are left alone."
    say "⚠️ With the owner's yes rerun rollback with --restart: for each running-at-baseline ferret it runs 'fy stop orphan <id> --yes' (interrupts what it is doing and closes its own web-terminal panes) then 'fy resume <id>'; a stopped-at-baseline one is only stopped, never resumed. No other ferret is touched."
  else
    # v4's 'fy restart' has no --force and refuses a harness it cannot see ("can't see what it is running"), which is exactly
    # what a v5 launch looks like, so it cannot undo v5's relaunch. What works on a real rollback (runs 7 and 8): v4's
    # 'fy stop orphan <id> --yes', then 'fy resume <id>' for a ferret that was running at the baseline. A ferret that was
    # STOPPED at the baseline and that v5 ran gets no resume: v4 must return it stopped, as at the backup. A stop is recorded
    # before the resume, so a rerun resumes instead of stopping twice.
    ps_json="$(fy4 ps -a --json)" || fail "v4 'fy ps -a --json' failed: nothing was handed back; run rollback --restart again"
    stopped_file="${base}/v4-stopped-ids.txt"
    for rid in ${hb_ids}; do
      if [ -f "${base}/v4-relaunched-ids.txt" ] && grep -qxF "${rid}" "${base}/v4-relaunched-ids.txt"; then
        n_hb=$((n_hb + 1)) done_hb="${done_hb} ${rid}"
        continue
      fi
      if ! { [ -f "${stopped_file}" ] && grep -qxF "${rid}" "${stopped_file}"; }; then
        if move_out="$(fy4 stop orphan "${rid}" --yes --reason "rollback: hand the ferret v5 relaunched back to a v4 launch" 2>&1)"; then
          echo "${rid}" >>"${stopped_file}"
        else
          relaunch_failed="${relaunch_failed}${relaunch_failed:+; }${rid} (stop refused: $(head -n 1 <<<"${move_out}" | cut -c1-160))"
          n_fail=$((n_fail + 1))
          continue
        fi
      fi
      if move_out="$(fy4 resume "${rid}" 2>&1)"; then
        echo "${rid}" >>"${base}/v4-relaunched-ids.txt"
        n_hb=$((n_hb + 1)) done_hb="${done_hb} ${rid}"
      else
        relaunch_failed="${relaunch_failed}${relaunch_failed:+; }${rid} (stopped, not resumed: $(head -n 1 <<<"${move_out}" | cut -c1-160))"
        n_fail=$((n_fail + 1))
      fi
    done
    # A ferret stopped at the baseline is NEVER stopped here on v4's word: step 1b already closed the v5 session it had, so a
    # "running" now is a v4 launch (the owner resumed it, or v4 revived it) and is the owner's. It is only reported.
    so_running=""
    for rid in ${so_ids}; do
      vstatus="$(jq -r --arg id "${rid}" '[.[] | select(.config.id == $id) | .state.status // ""][0] // ""' <<<"${ps_json}")" || vstatus="?"
      if stopped_state "${vstatus}"; then
        n_so=$((n_so + 1)) done_so="${done_so} ${rid}"
      else
        so_running="${so_running}${so_running:+; }${rid} (v4 shows '${vstatus:-no status}')"
      fi
    done
    n_left=$((nfer - n_hb - n_so - n_fail))
    say "📝 rollback --restart: handed back ${n_hb}, stopped as at the baseline ${n_so}, left alone ${n_left}, failed ${n_fail} (of ${nfer} baseline ferrets)"
    [ -z "${done_hb}" ] || say "📝 handed back to v4 (running at the baseline):${done_hb}"
    [ -z "${done_so}" ] || say "📝 stopped at the baseline, v5 had run them, v4 has them stopped:${done_so}"
    [ -z "${so_running}" ] || say "⚠️ stopped at the baseline, but v4 does not show them stopped now: ${so_running}. Left alone: v4 or the owner may have started them again, so the owner decides (to stop one: fy stop orphan <id> --yes)"
    [ -z "${un_ids}" ] || say "⚠️ left alone, the baseline cannot say whether they were running: ${un_ids}"
    if [ -z "${relaunch_failed}" ] && [ -n "${done_hb}" ]; then say "✅ every ferret that was running at the baseline and v5 relaunched now runs a v4 launch again. Ask the owner to send one of them a message and see it answer"; fi
  fi
  mark rolled-back
  say "✅ rolled back to v4 (${got}). The backup folder is now the live home; the v5 home, if any, is kept beside it"
  [ -z "${relaunch_failed}" ] || fail "v4 is back, but these ferrets could NOT be put back as they were at the baseline: ${relaunch_failed}. They still run v5-launched harnesses. Tell the owner; run rollback --restart again (it retries only these; a ferret already stopped is only resumed)"
  ;;
esac
