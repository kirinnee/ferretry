#!/usr/bin/env bash
F=packages/plugins/board/tests/unit/cli/flow-commands.test.ts
echo PATCH; echo ENDPATCH
bun test --config=bunfig.unit.toml --coverage $F >/tmp/k1.$$ 2>&1; echo UNIT=$?; grep -E '^ [0-9]+ (pass|fail)' /tmp/k1.$$
for s in cli/lib/work-commands.ts daemon/lib/work/triage-given.ts; do echo "== $s"; awk -v s="board/$s" '/^SF:/{on=index($0,s)>0} on&&/^DA:/{print substr($0,4)}' coverage/unit/lcov.info | awk -F, -v s="$s" '(s ~ /commands/ && $1>=52 && $1<=64) || (s ~ /given/ && $1>=36)' | tr '\n' ' '; echo; done
./scripts/validate/typecheck.sh >/tmp/ku.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/ku.$$ | cut -c1-300 | head -20
