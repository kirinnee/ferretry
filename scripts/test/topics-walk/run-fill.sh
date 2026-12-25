#!/bin/bash
# run-fill.sh <old sha> <run name> [fill-home args]  (geary) — on a test server: the OLD build is checked out beside, its own install, then fill-home.ts
# fills a home with it; then age-and-archive.ts lets the old build archive T2 by itself; then the home is tarred (column 0 of the walk).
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
if [ "${SKIP_AGE:-0}" != 1 ]; then
  T2=$(grep '"T2":' "$OUT/fill-ids.json" | head -1 | sed 's/.*: "\(A[0-9]*\)".*/\1/')
  CI=true TW_BG_DELAY=10 bun scripts/test/topics-walk/age-and-archive.ts "$OLD" "$OUT/gen" "$T2" --wait-seconds "${AGE_WAIT:-1200}" | tee "$OUT/age.log"
fi
tar -C "$OUT/gen" -cf "$OUT/filled-$OLDSHA.tar" fy-home user-home && echo "TAR: $OUT/filled-$OLDSHA.tar $(sha256sum "$OUT/filled-$OLDSHA.tar" | cut -c1-16)"
CI=true bun scripts/test/topics-walk/counts.ts "$OUT/gen/fy-home" "0 as filled" >"$OUT/counts-0.json" 2>&1
echo "counts-0: $(wc -c <"$OUT/counts-0.json") bytes"
ls -la "$OUT" 2>&1 | head -20
exit "$code"
