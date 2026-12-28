#!/usr/bin/env bash
echo PATCH; echo ENDPATCH
bun test --config=bunfig.unit.toml packages/plugins/loops/tests/unit/watch-cli.test.ts packages/plugins/loops/tests/unit/shown-commands-guard.test.ts >/tmp/k1.$$ 2>&1; echo UNIT=$?; grep -vE "^\(pass\)" /tmp/k1.$$ | cut -c1-240 | tail -40
bun test --timeout 120000 packages/plugins/loops/tests/integration/shown-commands-run.test.ts >/tmp/kl.$$ 2>&1; echo INT=$?; grep -vE "same  " /tmp/kl.$$ | cut -c1-600 | tail -40
./scripts/validate/rebuild-checks.sh 2>&1 | grep -vE "^✅" | tail -12; echo REBUILD=${PIPESTATUS[0]}
./scripts/validate/typecheck.sh >/tmp/ku.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/ku.$$ | cut -c1-300 | head
