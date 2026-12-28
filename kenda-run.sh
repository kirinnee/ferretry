#!/usr/bin/env bash
bun test --config=bunfig.unit.toml --coverage packages/plugins/loops/tests/unit > /tmp/k.$$ 2>&1; echo "UNIT=$?"; grep -aE '^ [0-9]+ (pass|fail)' /tmp/k.$$
ls -la coverage/unit | head; awk '/^SF:/{p=0} /^SF:.*rounds\/prompts.ts/{p=1} p&&/^(SF|DA|LF|LH)/{if($0!~/^DA/||$0~/,0$/)print}' coverage/unit/lcov.info
git log --oneline -1
timeout 900 ./scripts/validate/typecheck.sh > /tmp/kt.$$ 2>&1; echo "TSC=$?"; head -c 3000 /tmp/kt.$$
git checkout -q 5d90ce16f8f794c6e33bf025916105e8df2e4914 2>&1; git log --oneline -1
timeout 900 ./scripts/validate/typecheck.sh > /tmp/kt2.$$ 2>&1; echo "TSCBASE=$?"; grep -aE 'error TS' /tmp/kt2.$$ | sort -u | cut -c1-200 | head
