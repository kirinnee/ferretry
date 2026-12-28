#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/plugins/loops 2>&1 | tail -20
git add -A packages docs scripts config nix; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
./scripts/validate/typecheck.sh >/tmp/ku.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/ku.$$ | cut -c1-400 | head -40
t() { local n=$1; shift; timeout 1500 bun test "$@" >/tmp/k1.$$ 2>&1; echo "$n=$?"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail|skip)' /tmp/k1.$$ | sort -u | head -60; grep -B45 '^(fail)' /tmp/k1.$$ | grep -v '^(pass)' | cut -c1-260 | head -260; }
t UNIT --config=bunfig.unit.toml packages/plugins/loops/tests/unit packages/plugins/topics/tests/unit packages/plugins/agenda/tests/unit
t INT --config=bunfig.int.toml --timeout 120000 packages/plugins/loops/tests/integration
t UNITGEN scripts/gen/tests/ferret-texts.test.ts scripts/gen/tests/printed-commands.test.ts
bun scripts/gen/check.ts >/tmp/kc.$$ 2>&1; echo UNITCHECK=$?; grep '❌' /tmp/kc.$$ | cut -c1-600
