#!/usr/bin/env bash
set -euo pipefail

# THE NIGHTLY FULL COUNTS (config/full-tests.txt): every test with a FY_TEST_FULL=1 version, on the pinned Chrome (config/chrome-pin.json).
# Integration files first (the browser ones need the pinned Chrome warm), then the unit ones. Fails when any listed file fails.
cd "$(git rev-parse --show-toplevel)"
./scripts/ci/setup.sh
export FY_CI_SETUP_DONE=1
if pinned_chrome="$(bun scripts/ci/pin-chrome.ts)" && [[ -n ${pinned_chrome} ]]; then export PATH="${pinned_chrome}:${PATH}"; fi
./scripts/ci/warm-chrome.sh
status=0
bun scripts/ci/full-tests.ts run int || status=1
bun scripts/ci/full-tests.ts run unit || status=1
# The whole roads too long for every round, with the pinned Codex (config/codex-pin.json): without it they are red, never skipped.
export CODEX_SIT_REQUIRED=1
CODEX_SIT_BINARY="$(bun scripts/ci/pin-codex.ts)" || CODEX_SIT_BINARY=""
[[ -n ${CODEX_SIT_BINARY} ]] && export CODEX_SIT_BINARY || unset CODEX_SIT_BINARY
bun scripts/ci/full-tests.ts run sit || status=1
exit "${status}"
