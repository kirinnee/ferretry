#!/usr/bin/env bash
echo PATCH; echo ENDPATCH
./scripts/validate/test-tiers.sh >/tmp/kt.$$ 2>&1; echo "TIERS=$?"; grep -E '❌|violation' /tmp/kt.$$
f=packages/app/tests/unit/session/session-transport-moves.test.ts
for i in $(seq 1 20); do bun test --config=bunfig.unit.toml ./$f >/tmp/k1.$$ 2>&1; r=$?; [ $r = 0 ] || { echo "APP run $i red"; grep -E '^\(fail\)|^error' /tmp/k1.$$ | sort -u; }; done; echo "APPDONE 20"; grep -E '^ [0-9]+ (pass|fail)' /tmp/k1.$$
timeout 900 bun test --config=bunfig.unit.toml packages/app/tests/unit >/tmp/k1.$$ 2>&1; echo "UNITAPP=$?"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/k1.$$ | sort -u
