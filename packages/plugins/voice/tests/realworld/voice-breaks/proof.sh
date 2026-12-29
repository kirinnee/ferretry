#!/usr/bin/env bash
# The proof that the daemon's line of counts says what the person heard: one call quiet, then two calls whose way of sound is stopped on purpose (once, twice), in real Chrome, one after the other.
# proof.sh <cores for taskset, e.g. 0-3>  (run from the repository root on a test server; the models are as run.sh says)
#
# Each call writes one JSON line holding the rig's own numbers (gapCount, longestGapMs, gapTotalMs, from the page's `start` schedule) AND the daemon's
# `voice.stream.counts` line (`daemonCounts`) with `countsAgree`; `proof-verdict.ts` reads it. It ends RED (exit 1) when a call says "not known", when
# `countsAgree` is not true in every part, or when no line came at all. The quiet call must say NUMBERS. A stopped call must have EXACTLY the holes that were made
# (one stop = one hole of about a second, two = two), in the rig and in the daemon's line: see proof-verdict.ts.
set -u
CORES=${1:?}
here=$(dirname "$0")
base=${RIG_OUT_BASE:-$HOME/rig-voice-breaks}/proof-$(date +%m%d-%H%M%S)
mkdir -p "$base"
export RIG_OUT_BASE=$base
red=0
verdict() { # verdict <cell> [--needs-hole]: the newest file of that cell
  local file
  local dirs=("$base"/*-"$1")
  file=${dirs[${#dirs[@]} - 1]}/breaks-$1.jsonl
  bun "$here/proof-verdict.ts" "$file" "${2:-}"
}
RIG_JITTER=0 RIG_LOSS=0 RIG_RUNS=1 bash "$here/run.sh" "$CORES" proof-quiet
verdict proof-quiet || red=1
# Sound goes up to 2 s ahead, so a shaken link of 100 ms jitter hides behind the lead and makes no hole: a hole is MADE instead. The way of the sound is stopped
# for 3 s (longer than the 2 s lead), once and then twice, each in the middle of a long line; one stop leaves a hole of about a second. The rig counts the holes
# from the page's own schedule and the daemon from the page's report: both must say exactly n holes, the longest about a second, the same count, longest and total.
for stops in 1 2; do
  RIG_STALL_MS=3000 RIG_STALLS=$stops RIG_JITTER=0 RIG_LOSS=0 RIG_RUNS=1 bash "$here/run.sh" "$CORES" "proof-stop-$stops"
  verdict "proof-stop-$stops" "--holes=$stops" || red=1
done
echo "PROOF|END|$([ "$red" = 0 ] && echo GREEN || echo RED)"
exit "$red"
