#!/usr/bin/env bash
set -uo pipefail
# A throwaway look: the same real start on this head and on the public one before it, twice each.
file=packages/cli/tests/integration/helper-tools-real-daemon.test.ts
export FY_MODEL_CATALOG=off FY_LOCAL_MODELS=off FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off
here="$PWD"
public="${RUNNER_TEMP:-/tmp}/public"
git worktree add -q --detach "${public}" 886ef9090e2737376333690b8c5c59cbaf1de587
cp "${file}" "${public}/${file}"
cp -r packages/cli/tests/integration/support/. "${public}/packages/cli/tests/integration/support/"
for tree in "${here}" "${public}"; do
  cd "${tree}" || exit 1
  bun install --frozen-lockfile >/dev/null 2>&1 || echo "install failed"
done
for turn in 1 2; do
  for tree in "${here}" "${public}"; do
    cd "${tree}" || exit 1
    echo "######## turn ${turn}: $(git log -1 --format=%h) ${tree}"
    timeout 400 ./scripts/test/swept.sh bun test --config=bunfig.int.toml --timeout 120000 "./${file}" 2>&1
    echo "######## exit $?"
  done
done
exit 0
