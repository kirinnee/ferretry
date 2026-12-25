#!/bin/bash
# run-fill.sh <old sha> <run name>   (geary) — on a test server: the OLD build is checked out beside, its own install, then fill-home.ts fills a home with it.
set -u
OLDSHA=$1
RUN=$2
OLD="$HOME/runs/tw-old-$OLDSHA"
OUT="$HOME/runs/topics-home/$RUN"
git fetch -q origin "$OLDSHA" 2>&1 | tail -1
[ -d "$OLD" ] || git worktree add -q --detach "$OLD" "$OLDSHA" || {
  echo "NO OLD CHECKOUT"
  exit 5
}
[ -d "$OLD/node_modules" ] || (cd "$OLD" && bun install --frozen-lockfile 2>&1 | tail -2) || {
  echo "OLD INSTALL FAILED"
  exit 6
}
echo "old head: $(git -C "$OLD" rev-parse HEAD)"
mkdir -p "$OUT"
CI=true bun scripts/test/topics-walk/fill-home.ts "$OLD" "$OUT" "${@:3}"
code=$?
echo "fill exit: $code"
ls -la "$OUT" "$OUT/gen/fy-home/state" 2>&1 | head -40
exit "$code"
