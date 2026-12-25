#!/bin/bash
# run-rows.sh <old sha> <new sha> <tar of the filled home> <run name> [rows.ts args]  (geary) — the five extra rows on copies; both builds beside, own install.
set -u
OLDSHA=$1
NEWSHA=$2
TAR=$3
RUN=$4
OLD="$HOME/runs/tw-old-$OLDSHA"
NEW="$HOME/runs/tw-new-$NEWSHA"
OUT="$HOME/runs/topics-home/rows-$RUN"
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
cp "$(dirname "$TAR")/fill-ids.json" "$OUT/fill-ids.json" 2>/dev/null
CI=true TW_BG_DELAY=10 bun scripts/test/topics-walk/rows.ts --old "$OLD" --new "$NEW" --home "$OUT/src/fy-home" --out "$OUT" "${@:5}"
code=$?
echo "rows exit: $code"
exit "$code"
