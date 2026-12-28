#!/usr/bin/env bash
# on the server, in the worktree: the new build beside the older one
H=$(pwd)
O=$(mktemp -d /tmp/kenda-old-XXXXXX)
git worktree add --detach "$O/r" dcd9a34f7b667c0ce1325ad59416a17efd6f5cf2 >/tmp/kr.$$ 2>&1 || { tail -5 /tmp/kr.$$; exit 9; }
(cd "$O/r" && bun install --frozen-lockfile >/tmp/ki.$$ 2>&1; echo OLDINSTALL=$?; ls packages/core/kernel/host/*.gen.ts 2>/dev/null | head -3)
timeout 900 bun kenda-real.ts "$H" "$O/r"; echo REAL=$?
git worktree remove --force "$O/r"; echo CLEAN=$?
