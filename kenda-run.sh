#!/usr/bin/env bash
for f in packages/app/tests/unit/shell/hidden-panels-ask-nothing.test.tsx packages/plugins/projects/tests/unit/app/first-ferret-step.test.tsx packages/app/tests/unit/security/zod-jitless.test.ts packages/core/asks/tests/unit/daemon/find/search.test.ts packages/plugins/connections/tests/unit/app/auto-moves-once.test.ts ; do
bun test --config=bunfig.unit.toml $f >/tmp/kx.$$ 2>&1; echo "ALONE=$? $f"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kx.$$ | sort -u | cut -c1-240 | head -8; done
for f in packages/plugins/board/tests/integration/board/work-search-real.test.ts packages/plugins/conversation/tests/integration/app/hypermedia-csp.visual.test.ts ; do
CI=true ./scripts/test/swept.sh bun test --timeout 120000 $f >/tmp/kx.$$ 2>&1; echo "INTALONE=$? $f"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kx.$$ | sort -u | cut -c1-240 | head -8; grep -A14 -m2 "^error" /tmp/kx.$$ | cut -c1-240; done
uptime; echo PATCH; echo ENDPATCH
