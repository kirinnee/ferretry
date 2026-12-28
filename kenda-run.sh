#!/usr/bin/env bash
F=packages/plugins/loops/tests/unit/rounds-no-step-back.test.ts
bunx biome check --diagnostic-level=error $F 2>&1 | tail -20; echo "BIOME=$?"
timeout 900 bun test --config=bunfig.unit.toml --coverage --coverage-reporter=lcov --coverage-dir=/tmp/kcov.$$ packages/plugins/loops/tests/unit > /tmp/k.$$ 2>&1; echo "UNIT=$?"; grep -aE '^ [0-9]+ (pass|fail)|^\(fail\)|^error' /tmp/k.$$ | cut -c1-300
awk '/^SF:.*rounds\/prompts.ts/{p=1} p&&/^(SF|DA|LF|LH)/{if($0!~/^DA/||$0~/,0$/)print} /^end_of_record/{p=0}' /tmp/kcov.$$/lcov.info
P=packages/plugins/loops/daemon/lib/rounds/prompts.ts; cp $P /tmp/kp.$$; sed -i "s/    input.decision === undefined$/    true/" $P; echo BREAK; bun test --config=bunfig.unit.toml $F 2>&1 | grep -aE '^\(fail\)|^ [0-9]+ (pass|fail)'; cmp $P /tmp/kp.$$ >/dev/null && echo "BREAK DID NOT APPLY"; cp /tmp/kp.$$ $P
timeout 900 ./scripts/validate/typecheck.sh > /tmp/kt.$$ 2>&1; echo "TSC=$?"; grep -aE 'error TS' /tmp/kt.$$ | sort -u | cut -c1-330 | head
