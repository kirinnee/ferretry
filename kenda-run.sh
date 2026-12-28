#!/usr/bin/env bash
timeout 900 bun test --config=bunfig.unit.toml --coverage --coverage-reporter=lcov --coverage-dir=/tmp/kcov.$$ packages/plugins/loops/tests/unit > /tmp/k.$$ 2>&1; echo "UNIT=$?"; grep -aE '^ [0-9]+ (pass|fail)|^\(fail\)' /tmp/k.$$ | cut -c1-200
awk '/^SF:.*rounds\/prompts.ts/{p=1} p&&/^(SF|DA|LF|LH)/{if($0!~/^DA/||$0~/,0$/)print} /^end_of_record/{p=0}' /tmp/kcov.$$/lcov.info
echo TSC=skipped
