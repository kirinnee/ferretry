#!/usr/bin/env bash
echo PATCH; echo ENDPATCH
f=packages/cli/tests/integration/plugin-on-real-daemon.test.ts; H=$(pwd); O=$(mktemp -d /tmp/kenda-r20-XXXXXX)
git worktree add --detach "$O/r" bc3a11736cadfc7d328351f27ac56975470e917c >/tmp/kr.$$ 2>&1 || { tail -5 /tmp/kr.$$; exit 9; }
(cd "$O/r" && bun install --frozen-lockfile >/tmp/ki.$$ 2>&1; echo OLDINSTALL=$?)
for i in 1 2 3; do for w in "$H" "$O/r"; do cd $w; bun test --timeout 240000 ./$f >/tmp/k1.$$ 2>&1; echo "INT=$? $( [ $w = "$H" ] && echo MINE || echo ROUND20 ) $(grep -E '^Ran ' /tmp/k1.$$) load $(cut -d' ' -f1 /proc/loadavg)"; done; done
cd "$H"; git worktree remove --force "$O/r"; echo CLEAN=$?
