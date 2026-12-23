#!/usr/bin/env bash
set -euo pipefail

# THE READY CHECK, side by side (scripts/ci/ready.ts): on a test server, from the pushed head:
#   /tmp/claude-1000/heavy/remote.sh <lane> <full sha> ./scripts/ci/ready.sh
# FY_PREFLIGHT_BASE names the base, as for the preflight. Prints one table and `READY: GREEN` or `READY: RED (parts)`; exit 0 only if every
# part ran and was green. The setup and the generators run ONCE, here, before the parts start beside one another.
cd "$(git rev-parse --show-toplevel)"
./scripts/ci/setup.sh
export FY_CI_SETUP_DONE=1
export CI=true
./scripts/local/gen.sh
if pinned_chrome="$(bun scripts/ci/pin-chrome.ts)" && [[ -n ${pinned_chrome} ]]; then export PATH="${pinned_chrome}:${PATH}"; fi
exec bun scripts/ci/ready.ts "$@"
