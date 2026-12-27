#!/usr/bin/env bash
# One pinned cell of the voice-breaks rig on a test server: run.sh <cores for taskset, e.g. 16-19> <cell name> [VAR=value ...]
# Extra: BUSY_SKIP=1 leaves the first core free (all but one busy). BUSY_PER_CORE=<1|2> starts that many plain counting loops (nice BUSY_NICE, default 0) on EACH pinned core, ending by themselves after BUSY_S seconds (default 900).
# The models stay in /home/kirin/voice-models-native; the system's libstdc++ is handed to the voice host (FY_NATIVE_LD).
set -u
CORES=${1:?}
CELL=${2:?}
shift 2
OUTDIR=${RIG_OUT_BASE:-/home/kirin/rig-voice-breaks}/$(date +%m%d-%H%M%S)-$CELL
mkdir -p "$OUTDIR"
LD=/home/kirin/rig-times/ld-std
mkdir -p "$LD"
for l in libstdc++.so.6 libgcc_s.so.1; do ln -sf "/usr/lib/$(uname -m)-linux-gnu/$l" "$LD/$l"; done
export FY_NATIVE_LD=$LD
export FY_VOICE_RIG_CLASS=clean
BUSY_PER_CORE=0
BUSY_NICE=0
BUSY_S=900
BUSY_SKIP=0
for a in "$@"; do case $a in BUSY_PER_CORE=*) BUSY_PER_CORE=${a#BUSY_PER_CORE=} ;; BUSY_NICE=*) BUSY_NICE=${a#BUSY_NICE=} ;; BUSY_S=*) BUSY_S=${a#BUSY_S=} ;; BUSY_SKIP=*) BUSY_SKIP=${a#BUSY_SKIP=} ;; esac done
echo "RUN|cell=$CELL cores=$CORES host=$(hostname) load=$(cut -d' ' -f1-3 /proc/loadavg) $(date -Is) busy=$BUSY_PER_CORE nice=$BUSY_NICE"
if [ "$BUSY_PER_CORE" != 0 ]; then
  LO=${CORES%-*}
  HI=${CORES#*-}
  for c in $(seq "$((LO + BUSY_SKIP))" "$HI"); do for k in $(seq 1 "$BUSY_PER_CORE"); do nice -n "$BUSY_NICE" taskset -c "$c" timeout "$BUSY_S" sh -c 'while :; do :; done' >/dev/null 2>&1 & done done
  sleep 1
  echo "BUSY|$BUSY_PER_CORE loop(s) per core on $CORES, nice $BUSY_NICE; load now $(cut -d' ' -f1-3 /proc/loadavg)"
fi
env "$@" RIG_CELL="$CELL" RIG_OUT="$OUTDIR" taskset -c "$CORES" bun packages/plugins/voice/tests/realworld/voice-breaks/breaks.ts 2>&1 | tee "$OUTDIR/stdout.log" | grep -E '^(BREAKS|RESULT)' | cut -c1-260
echo "RC|${PIPESTATUS[0]}"
echo "RUN|done load=$(cut -d' ' -f1-3 /proc/loadavg) $(date -Is) out=$OUTDIR"
