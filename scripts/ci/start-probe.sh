#!/usr/bin/env bash
set -euo pipefail
# A throwaway look at five test files. It prints their own output, nothing of the machine.
bun install --frozen-lockfile >/dev/null 2>&1
d=./packages/cli/tests/integration
for i in 1 2; do
  echo "######## the five, ${i}"
  ./scripts/test/swept.sh bun test --config=bunfig.int.toml --timeout 120000 "${d}/helper-tools-real-daemon.test.ts" "${d}/top-level-start-real-daemon.test.ts" "${d}/top-level-waits-real-daemon.test.ts" "${d}/start-in-a-command-real-daemon.test.ts" "${d}/start-in-a-terminal-real-daemon.test.ts"
done
