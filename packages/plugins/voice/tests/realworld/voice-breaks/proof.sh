#!/usr/bin/env bash
# The proof that the daemon's line of counts says what the person heard: one call quiet, one call with a shaken link, in real Chrome, one after the other.
# proof.sh <cores for taskset, e.g. 0-3>  (run from the repository root on a test server; the models are as run.sh says)
#
# Each call writes one JSON line holding the rig's own numbers (gapCount, longestGapMs, gapTotalMs, from the page's `start` schedule) AND the daemon's
# `voice.stream.counts` line (`daemonCounts`) with `countsAgree`; `proof-verdict.ts` reads it. It ends RED (exit 1) when a call says "not known", when
# `countsAgree` is not true in every part, or when no line came at all. The quiet call must say NUMBERS. The shaken call must have at least one hole,
# or it proves nothing: it is tried again with another seed (up to 3), and RED if none ever had one.
set -u
CORES=${1:?}
here=$(dirname "$0")
base=${RIG_OUT_BASE:-$HOME/rig-voice-breaks}/proof-$(date +%m%d-%H%M%S)
mkdir -p "$base"
export RIG_OUT_BASE=$base
red=0
verdict() { # verdict <cell> [--needs-hole]: the newest file of that cell
  local file
  file=$(ls -d "$base"/*-"$1" 2>/dev/null | tail -n 1)/breaks-$1.jsonl
  bun "$here/proof-verdict.ts" "$file" "${2:-}"
}
RIG_JITTER=0 RIG_LOSS=0 RIG_RUNS=1 bash "$here/run.sh" "$CORES" proof-quiet
verdict proof-quiet || red=1
for seed in 1 2 3; do
  RIG_SEED=$seed RIG_JITTER=100 RIG_LOSS=0.01 RIG_RUNS=1 bash "$here/run.sh" "$CORES" "proof-shaken-$seed"
  verdict "proof-shaken-$seed" --needs-hole
  rc=$?
  [ "$rc" = 2 ] && continue
  [ "$rc" = 0 ] || red=1
  break
done
[ "${rc:-1}" = 2 ] && {
  echo "PROOF|RED|no shaken call had a hole in 3 seeds"
  red=1
}
echo "PROOF|END|$([ "$red" = 0 ] && echo GREEN || echo RED)"
exit "$red"
