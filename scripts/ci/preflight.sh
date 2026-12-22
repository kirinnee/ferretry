#!/usr/bin/env bash
set -euo pipefail

# THE PREFLIGHT (scripts/ci/preflight.ts): run before READY, on a test server, from the pushed head:
#   /tmp/claude-1000/heavy/remote.sh <lane> <full sha> ./scripts/ci/preflight.sh
# Prints READY, or the exact gaps (5.0 checks, int ledger of changed adapters, unit ledger of changed lib files, manifest follow-ups).
cd "$(git rev-parse --show-toplevel)"
./scripts/ci/setup.sh
export FY_CI_SETUP_DONE=1
export CI=true
./scripts/local/gen.sh
if pinned_chrome="$(bun scripts/ci/pin-chrome.ts)" && [[ -n ${pinned_chrome} ]]; then export PATH="${pinned_chrome}:${PATH}"; fi
exec bun scripts/ci/preflight.ts "$@"
