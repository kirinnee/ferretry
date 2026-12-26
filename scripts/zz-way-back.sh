#!/usr/bin/env bash
# On the server, inside the final checkout: puts part 1 beside it and walks there and back.
set -uo pipefail
part1=$1; export WAYBACK_LOOPS=${2:-on}; beside="$PWD/../wayback-part1-$$"
trap 'git worktree remove --force "$beside" >/dev/null 2>&1 || true' EXIT
git fetch -q origin "$part1" && git worktree add -q --detach "$beside" "$part1" || exit 3
(cd "$beside" && bun install --frozen-lockfile 2>&1 | tail -2) || exit 4
case "$WAYBACK_LOOPS" in old|never) export WAYBACK_FIRST="$beside";; esac
WAYBACK_PART1="$beside" CI=true bun test --config=bunfig.int.toml --timeout 900000 ./packages/cli/tests/integration/zz-way-back.test.ts 2>&1
