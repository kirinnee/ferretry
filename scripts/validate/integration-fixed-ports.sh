#!/usr/bin/env bash
set -euo pipefail

# Fails when an integration or SIT test names a fixed TCP port.
#
# WHY. The integration tier runs five parallel streams per CI job and several agents' suites on one dev box. A test that
# serves on a literal port collides with another stream's server ("Failed to start server. Is port 7489 in use?",
# rc.2 verify run, shard 8, 0 tests ran). Worse, on a dev box a literal port can name a REAL daemon: 7457 is the
# owner's preview daemon, and a test that binds or dials 7431, 7457, 7458, 7461, 7616 or 7617 talks to it. A test serves
# on port 0 and reads the real port back (`server.port`, the daemon's run record, `DevToolsActivePort`).
#
# WHAT IS MATCHED, in code lines of the integration and SIT trees (comment lines are skipped):
#   1. a literal 7430-7499 or 7600-7699 (the daemon's default range and the test ranges), and
#   2. a literal of four or more digits handed to a listener: `port: N`, `.listen(N`, `--remote-debugging-port=N`, `--port=N`, `FY_PORT: 'N'`.
# A line that is only a string a fake answers to (a faked probe or fetcher, a URL a refusal message names) is allowed
# per FILE in scripts/validate/integration-fixed-ports.allow: `path<TAB>reason`. The reason says why nothing connects.
#
# Exit codes follow the repo convention: 0 clean, 1 a violation, 2 a broken gate.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

allow_file="scripts/validate/integration-fixed-ports.allow"
scopes=(
  'packages/*/tests/integration/**' 'packages/*/tests/sit/**'
  'packages/*/*/tests/integration/**' 'packages/*/*/tests/sit/**'
  'tests/integration/**' 'tests/sit/**'
)
code_scopes=()
for scope in "${scopes[@]}"; do
  code_scopes+=("${scope}.ts" "${scope}.tsx" "${scope}.js" "${scope}.mjs" "${scope}.sh")
done

named='(^|[^0-9A-Za-z_.-])(74[3-9][0-9]|76[0-9]{2})([^0-9A-Za-z_-]|$)'
served="((^|[^A-Za-z])port['\"]?[[:space:]]*[:=][[:space:]]*[1-9][0-9]{3,}|\\.listen\\([[:space:]]*[1-9][0-9]{3,}|remote-debugging-port=[1-9]|--port=[1-9][0-9]{3,}|FY_PORT['\"]?[[:space:]]*[:=][[:space:]]*['\"]?[1-9][0-9]{3,})"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

search() {
  local out="$1" pattern="$2" status=0
  git grep -n -E "${pattern}" -- "${code_scopes[@]}" >"${out}" 2>"${tmp_dir}/err" || status=$?
  case "${status}" in
  0 | 1) ;;
  *)
    echo "❌ git grep failed (exit ${status}) while searching test trees for fixed ports:" >&2
    cat "${tmp_dir}/err" >&2
    exit 2
    ;;
  esac
}

search "${tmp_dir}/named" "${named}"
search "${tmp_dir}/served" "${served}"
cat "${tmp_dir}/named" "${tmp_dir}/served" | sort -u >"${tmp_dir}/raw"

# `path:line:text` — drop comment lines, and any file the allow list names.
allowed="${tmp_dir}/allowed"
if [ -f "${allow_file}" ]; then
  awk -F '\t' '!/^#/ && NF >= 2 { print $1 }' "${allow_file}" >"${allowed}"
else
  echo "❌ ${allow_file} is missing" >&2
  exit 2
fi
awk -F ':' -v allowed="${allowed}" '
  BEGIN { while ((getline line < allowed) > 0) ok[line] = 1 }
  {
    text = $0; sub(/^[^:]*:[0-9]+:/, "", text)
    if (text ~ /^[[:space:]]*(\/\/|\*|\/\*|#)/) next
    if ($1 in ok) next
    print
  }' "${tmp_dir}/raw" >"${tmp_dir}/hits"

# A stale allow-list entry hides nothing and must go.
stale=0
while IFS= read -r path; do
  if ! grep -q "^${path}:" "${tmp_dir}/raw"; then
    echo "❌ ${allow_file} names ${path}, which no longer holds a fixed port: delete the line" >&2
    stale=1
  fi
done <"${allowed}"

if [ -s "${tmp_dir}/hits" ]; then
  echo "❌ integration or SIT tests name a fixed port:" >&2
  sed 's/^/  /' "${tmp_dir}/hits" >&2
  cat >&2 <<'GUIDANCE'

Serve on port 0 and read the real port back (`Bun.serve({ port: 0 })` then `server.port` / `server.url.origin`;
`--remote-debugging-port=0` then Chrome's `DevToolsActivePort`; a daemon's run record). When a port must be known
before the process binds (a config the daemon reads at boot), ask the system for one and release it at once
(`Bun.serve({ port: 0 })`, read `.port`, `stop()`). A literal 7431, 7457, 7458, 7461, 7616 or 7617 can name a REAL daemon on a
dev box. A line that is only a string a fake answers to goes on scripts/validate/integration-fixed-ports.allow with the reason.
GUIDANCE
  exit 1
fi
[ "${stale}" -eq 0 ] || exit 1

echo "✅ no integration or SIT test names a fixed port"
