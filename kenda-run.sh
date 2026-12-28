#!/usr/bin/env bash
bun install --frozen-lockfile >/tmp/ki.$$ 2>&1; echo INSTALL=$?; echo PATCH; echo ENDPATCH
t() { local n=$1; shift; timeout 2400 bun test "$@" >/tmp/k1.$$ 2>&1; echo "$n=$?"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail|skip)' /tmp/k1.$$ | sort -u | head -60; grep -B45 '^(fail)' /tmp/k1.$$ | grep -v '^(pass)' | cut -c1-300 | head -240; }
t INTL --timeout 120000 packages/plugins/loops/tests/integration packages/plugins/loops/tests/sit
t INTK --timeout 120000 packages/core/kernel/tests/integration/host/boot.test.ts packages/core/kernel/tests/integration/host/simple-mode.test.ts packages/core/kernel/tests/integration/host/before-listen.test.ts
t INTC --timeout 180000 $(ls packages/cli/tests/integration/*loop*.test.ts packages/cli/tests/integration/*board-steps*.test.ts packages/cli/tests/integration/new-home*.test.ts packages/cli/tests/integration/merge-yes*.test.ts packages/cli/tests/integration/the-road*.test.ts packages/cli/tests/integration/*tiny*.test.ts packages/cli/tests/integration/*plugin*.test.ts | sort -u)
t INTB --timeout 120000 packages/plugins/board/tests/integration packages/plugins/git-accounts/tests/integration
