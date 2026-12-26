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
env "$@" RIG_CPUS="$LABEL" RIG_TAG="$TAG" RIG_OUT="$OUTDIR" taskset -c "$CORES" bun packages/plugins/voice/tests/realworld/voice-first-sound/first-sound.ts >"$OUTDIR/stdout.log" 2>&1
echo "RC|$?"
tail -3 "$OUTDIR/stdout.log" | cut -c1-300
grep -E '"kind":"(setup|engines|end)"' "$OUTDIR"/first-sound-*.jsonl | cut -c1-600
bun packages/plugins/voice/tests/realworld/voice-first-sound/summarize.ts "$OUTDIR"/first-sound-*.jsonl
echo "RUN|done $(cut -d' ' -f1-3 /proc/loadavg) $(date -Is) out=$OUTDIR"
