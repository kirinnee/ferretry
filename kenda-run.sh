#!/usr/bin/env bash
F=packages/plugins/board/tests/unit/cli/flow-commands.test.ts
bunx biome check --write --diagnostic-level=error $F 2>&1 | tail -12
echo PATCH; echo ENDPATCH
bun test --config=bunfig.unit.toml --coverage --coverage-reporter=lcov --coverage-dir=/tmp/kcov.$$ $F >/tmp/k1.$$ 2>&1; echo UNIT=$?; tail -60 /tmp/k1.$$ | cut -c1-300
for s in cli/lib/work-commands.ts daemon/lib/work/triage-given.ts; do echo "== $s"; awk -v s="$s" '/^SF:/{on=index($0,s)>0} on&&/^DA:/{split(substr($0,4),a,",");printf "%s:%s ",a[1],a[2]} END{print ""}' /tmp/kcov.$$/lcov.info | tr ' ' '\n' | awk -F: -v s="$s" '(s ~ /commands/ && $1>=46 && $1<=71) || s ~ /given/' | tr '\n' ' '; echo; done
./scripts/validate/typecheck.sh >/tmp/ku.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/ku.$$ | cut -c1-300 | head -20
