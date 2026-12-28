#!/usr/bin/env bash
f=packages/plugins/plugin-host/tests/integration/startup-isolation.test.ts
CI=true ./scripts/test/swept.sh bun test --timeout 120000 $f >/tmp/kx.$$ 2>&1; echo "INTALONE=$? $f"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail|skip)|planted bunfig' /tmp/kx.$$ | sort -u | cut -c1-240 | head -12; grep -A14 -m2 "^error" /tmp/kx.$$ | cut -c1-240
uptime; echo PATCH; echo ENDPATCH
