#!/bin/bash
# run-s1row2.sh <tar of the home with the open "Not heard" item> <old sha> <new sha> (geary) — row 2 of the S1 data walk: OLD opens it, NEW again, OLD once more; counts. Never touches the tar.
set -u
TAR=$1
OLD="$HOME/runs/tw-old-$2"
NEW="$HOME/runs/tw-new-$3"
for pair in "$OLD:$2" "$NEW:$3"; do
  dir=${pair%%:*}
  sha=${pair##*:}
  git fetch -q origin "$sha" 2>&1 | tail -1
  [ -d "$dir" ] || git worktree add -q --detach "$dir" "$sha" || {
    echo "NO CHECKOUT $sha"
    exit 5
  }
  [ -d "$dir/node_modules" ] || (cd "$dir" && bun install --frozen-lockfile 2>&1 | tail -1)
  [ -f "$dir/.tw-gen" ] || { (cd "$dir" && ./scripts/local/gen.sh 2>&1 | tail -1) && touch "$dir/.tw-gen"; }
done
OUT="$HOME/runs/topics-home/s1row2-$$"
mkdir -p "$OUT/src"
tar -C "$OUT/src" -xf "$TAR" || {
  echo "UNTAR FAILED"
  exit 7
}
HOMEDIR=$(find "$OUT/src" -maxdepth 2 -name fy-home -type d | head -1)
CI=true TW_BG_DELAY=10 bun scripts/test/topics-walk/s1row2.ts --old "$OLD" --new "$NEW" --home "$HOMEDIR" --out "$OUT/walk" "${@:4}"
