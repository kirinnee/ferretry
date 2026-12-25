#!/bin/bash
# run-s1rows.sh <old sha> <new sha> <tar> (geary) — data walk of round S1, row 3. Needs both trees (made by run-walk.sh).
set -u
OLD="$HOME/runs/tw-old-$1"
NEW="$HOME/runs/tw-new-$2"
TAR=$3
OUT="$HOME/runs/topics-home/s1rows-$$"
for d in "$OLD" "$NEW"; do [ -f "$d/.tw-gen" ] || {
  echo "tree $d not ready"
  exit 5
}; done
mkdir -p "$OUT/src"
tar -C "$OUT/src" -xf "$TAR"
CI=true TW_BG_DELAY=3600 bun scripts/test/topics-walk/s1rows.ts --old "$OLD" --new "$NEW" --home "$OUT/src/fy-home" --out "$OUT"
