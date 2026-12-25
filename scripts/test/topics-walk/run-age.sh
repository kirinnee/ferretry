#!/bin/bash
# run-age.sh <old sha> <run name>  (geary) — the second half of run-fill.sh on a home that is already filled: the OLD build archives T2 by itself (background jobs on), then the home is tarred again.
set -u
OLDSHA=$1
RUN=$2
OLD="$HOME/runs/tw-old-$OLDSHA"
OUT="$HOME/runs/topics-home/$RUN"
T2=$(grep '"T2":' "$OUT/fill-ids.json" | head -1 | sed 's/.*: "\(A[0-9]*\)".*/\1/')
CI=true TW_BG_DELAY=10 bun scripts/test/topics-walk/age-and-archive.ts "$OLD" "$OUT/gen" "$T2" --no-shift --wait-seconds "${AGE_WAIT:-1500}" | tee "$OUT/age2.log"
tar -C "$OUT/gen" -cf "$OUT/filled-archived-$OLDSHA.tar" fy-home user-home && echo "TAR: $OUT/filled-archived-$OLDSHA.tar $(sha256sum "$OUT/filled-archived-$OLDSHA.tar" | cut -c1-16)"
CI=true bun scripts/test/topics-walk/counts.ts "$OUT/gen/fy-home" "0 as filled" >"$OUT/counts-0.json" 2>&1
echo "counts-0: $(wc -c <"$OUT/counts-0.json") bytes"
