#!/usr/bin/env bash
./scripts/validate/test-tiers.sh >/tmp/k1.$$ 2>&1; echo TIERS=$?; tail -4 /tmp/k1.$$ | cut -c1-200
./scripts/validate/typecheck.sh >/tmp/kt.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/kt.$$ | cut -c1-260 | head
for h in a-deadcode a-deadcode-production; do ./scripts/ci/gate-hook.sh $h >/tmp/kk.$$ 2>&1; echo KNIP=$?; done
echo PATCH; echo ENDPATCH
