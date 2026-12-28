#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/plugins/loops packages/plugins/board packages/plugins/agenda/tests packages/cli docs 2>&1 | tail -20
git add -A packages; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
timeout 900 ./scripts/validate/typecheck.sh > /tmp/kt.$$ 2>&1; echo "TSC=$?"; grep -aE 'error TS' /tmp/kt.$$ | sort -u | cut -c1-330 | head -60
t() { local n=$1; shift; timeout 1500 bun test "$@" >/tmp/k1.$$ 2>&1; echo "$n=$?"; awk '/^\(fail\)/{print buf; print; buf=""; next} /^\(pass\)/{buf=""; next} {buf=buf "\n" $0; if (length(buf)>1500) buf=substr(buf,length(buf)-1500)}' /tmp/k1.$$ | grep -vE '^\s*$|^\s+at ' | cut -c1-330 | head -${LIM:-260}; grep -aE '^ [0-9]+ (pass|fail)|error: Cannot|SyntaxError' /tmp/k1.$$ | sort -u; }
t CLIUNIT --config=bunfig.unit.toml packages/cli/tests/unit
t CLIINT --timeout 120000 packages/cli/tests/integration/gone-words-paste.test.ts packages/cli/tests/integration/board-steps-loops-off-real-daemon.test.ts packages/cli/tests/integration/board-steps-loops-real-daemon.test.ts packages/cli/tests/integration/board-steps-real-daemon.test.ts packages/cli/tests/integration/board-work-real-daemon.test.ts packages/cli/tests/integration/merge-yes-real-daemon.test.ts packages/cli/tests/integration/tasks-without-agenda-real-daemon.test.ts
t UNIT --config=bunfig.unit.toml packages/plugins/board/tests/unit packages/plugins/loops/tests/unit packages/plugins/rounds/tests packages/plugins/agenda/tests/unit
t INT --timeout 120000 packages/plugins/board/tests/integration packages/plugins/loops/tests/integration
