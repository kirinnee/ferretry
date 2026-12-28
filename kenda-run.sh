#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/plugins/board packages/cli/tests scripts/validate/route-security.json 2>&1 | tail -5
git add -A packages scripts; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
t() { local n=$1; shift; timeout 1500 bun test "$@" >/tmp/k1.$$ 2>&1; echo "$n=$?"; awk '/^\(fail\)/{print buf; print; buf=""; next} /^\(pass\)/{buf=""; next} {buf=buf "\n" $0; if (length(buf)>1500) buf=substr(buf,length(buf)-1500)}' /tmp/k1.$$ | grep -vE '^\s*$|^\s+at ' | cut -c1-330 | head -160; grep -aE '^ [0-9]+ (pass|fail)|error: Cannot|SyntaxError' /tmp/k1.$$ | sort -u; }
echo TSC=skipped
t INT --timeout 120000 packages/plugins/board/tests/integration/daemon/no-review.test.ts packages/plugins/board/tests/integration/daemon/task-without-loop.test.ts packages/cli/tests/integration/board-steps-loops-real-daemon.test.ts
bun scripts/validate/route-security.ts 2>&1 | tail -5; echo "ROUTES=${PIPESTATUS[0]}"
bunx knip --config knip.ts 2>&1 | tail -15; echo "KNIP=${PIPESTATUS[0]}"
bunx knip --config knip.production.ts 2>&1 | tail -15; echo "KNIPP=${PIPESTATUS[0]}"
