#!/usr/bin/env bash
echo PATCH; echo ENDPATCH
f=packages/app/tests/unit/session/session-transport-moves.test.ts; H=$(pwd); O=$(mktemp -d /tmp/kenda-r20-XXXXXX)
force() { for ms in 40 5 1 0; do sed "s/setTimeout(resolve, 40)/setTimeout(resolve, $ms)/" $f > ${f%.test.ts}-forced.test.ts; bun test --config=bunfig.unit.toml ./${f%.test.ts}-forced.test.ts >/tmp/k1.$$ 2>&1; echo "$1 settle=$ms exit=$?"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/k1.$$ | sort -u; done; rm -f ${f%.test.ts}-forced.test.ts; }
force MINE
git worktree add --detach "$O/r" bc3a11736cadfc7d328351f27ac56975470e917c >/tmp/kr.$$ 2>&1 || { tail -5 /tmp/kr.$$; exit 9; }
cd "$O/r" && bun install --frozen-lockfile >/tmp/ki.$$ 2>&1; echo OLDINSTALL=$?
force ROUND20
cd "$H"; git worktree remove --force "$O/r"; echo CLEAN=$?
