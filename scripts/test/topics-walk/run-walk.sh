#!/bin/bash
# run-walk.sh <old sha> <new sha> <tar of the filled home> <run name> [walk1.ts args]  (geary) — on a test server: both builds checked out beside with their own install,
# the filled home untarred to a copy, then walk1.ts walks it. Never touches the tar or the filled home itself.
set -u
OLDSHA=$1
NEWSHA=$2
TAR=$3
RUN=$4
OLD="$HOME/runs/tw-old-$OLDSHA"
NEW="$HOME/runs/tw-new-$NEWSHA"
OUT="$HOME/runs/topics-home/walk-$RUN"
for pair in "$OLD:$OLDSHA" "$NEW:$NEWSHA"; do
  dir=${pair%%:*}
  sha=${pair##*:}
  git fetch -q origin "$sha" 2>&1 | tail -1
  [ -d "$dir" ] || git worktree add -q --detach "$dir" "$sha" || {
    echo "NO CHECKOUT $sha"
    exit 5
  }
  [ -d "$dir/node_modules" ] || (cd "$dir" && bun install --frozen-lockfile 2>&1 | tail -2) || {
    echo "INSTALL FAILED $sha"
    exit 6
  }
  [ -f "$dir/.tw-gen" ] || { (cd "$dir" && ./scripts/local/gen.sh 2>&1 | tail -2) && touch "$dir/.tw-gen"; }
  echo "head: $(git -C "$dir" rev-parse HEAD)"
done
mkdir -p "$OUT/src"
tar -C "$OUT/src" -xf "$TAR" || {
  echo "UNTAR FAILED"
  exit 7
}
CI=true TW_BG_DELAY=10 bun scripts/test/topics-walk/walk1.ts --old "$OLD" --new "$NEW" --home "$OUT/src/fy-home" --out "$OUT" "${@:5}"
code=$?
echo "walk exit: $code"
exit "$code"
