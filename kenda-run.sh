#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/plugins/loops packages/plugins/rounds packages/plugins/board packages/cli/src packages/cli/tests packages/core/kernel/contract packages/core/kernel/plugin.ts scripts/gen/tests scripts/validate/merge-grant-stores-exemption.ts 2>&1 | tail -30
rm -f kenda-run.sh.bak; git add -A packages docs scripts config; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
./scripts/validate/typecheck.sh >/tmp/ku.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/ku.$$ | cut -c1-400 | head -40
t() { local n=$1; shift; timeout 1500 bun test "$@" >/tmp/k1.$$ 2>&1; echo "$n=$?"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail|skip)' /tmp/k1.$$ | sort -u | head -60; grep -B45 '^(fail)' /tmp/k1.$$ | grep -v '^(pass)' | cut -c1-260 | head -260; }
t UNIT --config=bunfig.unit.toml packages/plugins/loops/tests/unit packages/plugins/board/tests/unit/cli packages/plugins/topics/tests/unit packages/plugins/projects/tests/unit packages/plugins/git-accounts/tests/unit packages/cli/tests/unit packages/core/kernel/tests/unit
t UNITGEN scripts/gen/tests scripts/validate
bun scripts/validate/route-security.ts --write; echo RSEC; ./scripts/validate/bun-deps-hash.sh --refresh 2>&1 | tail -4; git status --short nix scripts bun.lock | head; echo ==HASHDIFF; git diff HEAD -- nix scripts/validate/route-security.json; echo ==ENDHASH
bun scripts/gen/check.ts >/tmp/kc.$$ 2>&1; echo UNITCHECK=$?; tail -60 /tmp/kc.$$ | cut -c1-300
