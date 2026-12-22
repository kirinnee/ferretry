#!/usr/bin/env bash
set -euo pipefail

# Fails when a test file that runs cases concurrently hands a pending promise to `.rejects` / `.resolves`.
# Bun 1.4.4 loses a child's pipe close inside those matchers; `settled()` waits first. The why, the rule and the
# exit codes are in scripts/validate/settle-before-match.ts.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

scanner="scripts/validate/settle-before-match.ts"
[ ! -f "${scanner}" ] && echo "❌ missing scanner: ${scanner}" >&2 && exit 2
! command -v bun >/dev/null 2>&1 && echo "❌ bun is required to run ${scanner}" >&2 && exit 2

exec bun "${scanner}" "${root_dir}"
