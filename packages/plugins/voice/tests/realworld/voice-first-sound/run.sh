#!/usr/bin/env bash
# One pinned run of the first-sound rig on a test server: run.sh <cores for taskset, e.g. 16-23> <label, e.g. 8> <tag, e.g. before> [VAR=value ...]
# The models stay where the Dec 22 rig left them (/home/kirin/voice-models-native). The system's libstdc++ is handed to the voice host (FY_NATIVE_LD) until the Nix fix is in.
set -u
CORES=${1:?}
LABEL=${2:?}
TAG=${3:?}
shift 3
OUTDIR=/home/kirin/rig-first-sound/out-$(date +%m%d-%H%M%S)-$LABEL-$TAG
mkdir -p "$OUTDIR"
echo "RUN|cores=$CORES label=$LABEL tag=$TAG host=$(hostname) load=$(cut -d' ' -f1-3 /proc/loadavg) $(date -Is)"
LD=/home/kirin/rig-times/ld-std
mkdir -p "$LD"
for l in libstdc++.so.6 libgcc_s.so.1; do ln -sf "/usr/lib/$(uname -m)-linux-gnu/$l" "$LD/$l"; done
export FY_NATIVE_LD=$LD
# RIG_BUSY_NICE=<n>: the loops run at that nice value (19 = lower than the voice, as Ferretry runs ferrets). RIG_BUSY=<seconds>: a busy computer: every core but the first of <cores> (a range a-b) runs a plain counting loop of ours that ends by itself after that many seconds.
for a in "$@"; do case $a in RIG_BUSY=*) BUSY=${a#RIG_BUSY=} ;; RIG_BUSY_NICE=*) BNICE=${a#RIG_BUSY_NICE=} ;; esac done
if [ "${BUSY:-0}" != 0 ]; then
  LO=${CORES%-*}
  HI=${CORES#*-}
  for c in $(seq $((LO + 1)) "$HI"); do nice -n "${BNICE:-0}" taskset -c "$c" timeout "$BUSY" sh -c 'while :; do :; done' >/dev/null 2>&1 & done
  echo "BUSY|loops on cores $((LO + 1))-$HI for $BUSY s"
fi
env "$@" RIG_CPUS="$LABEL" RIG_TAG="$TAG" RIG_OUT="$OUTDIR" taskset -c "$CORES" bun packages/plugins/voice/tests/realworld/voice-first-sound/first-sound.ts >"$OUTDIR/stdout.log" 2>&1
echo "RC|$?"
tail -3 "$OUTDIR/stdout.log" | cut -c1-300
grep -E '"kind":"(setup|engines|end)"' "$OUTDIR"/first-sound-*.jsonl | cut -c1-600
bun packages/plugins/voice/tests/realworld/voice-first-sound/summarize.ts "$OUTDIR"/first-sound-*.jsonl
echo "RUN|done $(cut -d' ' -f1-3 /proc/loadavg) $(date -Is) out=$OUTDIR"
