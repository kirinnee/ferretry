#!/usr/bin/env bash
# One pinned cell of the voice-breaks rig on a test server: run.sh <cores for taskset, e.g. 16-19> <cell name> [VAR=value ...]
#
# The load of the cell (all optional; the models stay in $HOME/voice-models-native, the system's libstdc++ goes to the voice host as FY_NATIVE_LD):
#   BUSY_PER_CORE=<1|2>  that many plain counting loops on EACH pinned core (nice BUSY_NICE, default 0), ending by themselves after BUSY_S seconds (default 600) and ended at the end of the cell by their own pids
#   BUSY_SKIP=1          leaves the first core free (all but one busy)
#   FERRETS=<n>          n busy ferrets that run a build: one counting loop each, spread over the pinned cores, ending by themselves after BUSY_S seconds
#   SLICES=1             the layout a real install with limits makes (docs/ferret-limits.md): each ferret in its own scope below `rig_fleet.slice`
#                        (CPUWeight 50, a ferret 100), the rig (daemon, voice host) in its own scope below app.slice (the daemon's place, weight 100). SLICES=0
#                        (default): no slices, every loop and the rig side by side as one user's processes (limits off, macOS, a bare `fy start`).
#   HOSTNICE=<n>         throwaway: the voice host's own priority (the product has HOST_NICE = 10 in daemon/worker/voice-host.ts); only the checkout of this run changes.
set -u
CORES=${1:?}
CELL=${2:?}
shift 2
OUTDIR=${RIG_OUT_BASE:-$HOME/rig-voice-breaks}/$(date +%m%d-%H%M%S)-$CELL
mkdir -p "$OUTDIR"
LD=$HOME/rig-times/ld-std
mkdir -p "$LD"
for l in libstdc++.so.6 libgcc_s.so.1; do ln -sf "/usr/lib/$(uname -m)-linux-gnu/$l" "$LD/$l"; done
export FY_NATIVE_LD=$LD
export FY_VOICE_RIG_CLASS=clean
BUSY_PER_CORE=0
BUSY_NICE=0
BUSY_S=600
BUSY_SKIP=0
PIDS=()
# A cancelled run (the caller sends TERM) must not leave its loops behind: only our own, by the numbers noted when they were started.
trap 'if [ "${#PIDS[@]}" != 0 ]; then kill "${PIDS[@]}" 2>/dev/null; fi' EXIT TERM INT
FERRETS=0
SLICES=0
HOSTNICE=10
for a in "$@"; do case $a in
  BUSY_PER_CORE=*) BUSY_PER_CORE=${a#BUSY_PER_CORE=} ;;
  BUSY_NICE=*) BUSY_NICE=${a#BUSY_NICE=} ;;
  BUSY_S=*) BUSY_S=${a#BUSY_S=} ;;
  BUSY_SKIP=*) BUSY_SKIP=${a#BUSY_SKIP=} ;;
  FERRETS=*) FERRETS=${a#FERRETS=} ;;
  SLICES=*) SLICES=${a#SLICES=} ;;
  HOSTNICE=*) HOSTNICE=${a#HOSTNICE=} ;;
  esac done
LO=${CORES%-*}
HI=${CORES#*-}
NCORES=$((HI - LO + 1))
echo "RUN|cell=$CELL cores=$CORES host=$(hostname) load=$(cut -d' ' -f1-3 /proc/loadavg) $(date -Is) busy=$BUSY_PER_CORE ferrets=$FERRETS slices=$SLICES hostnice=$HOSTNICE nice=$BUSY_NICE"

if [ "$HOSTNICE" != 10 ]; then
  sed -i "s/^const HOST_NICE = 10;/const HOST_NICE = $HOSTNICE;/" packages/plugins/voice/daemon/worker/voice-host.ts
  grep -n "^const HOST_NICE" packages/plugins/voice/daemon/worker/voice-host.ts
fi

RUNWRAP=()
if [ "$SLICES" = 1 ]; then
  XDG_RUNTIME_DIR=/run/user/$(id -u)
  export XDG_RUNTIME_DIR
  export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus
  UNIT=$HOME/.config/systemd/user/rig_fleet.slice
  if [ ! -f "$UNIT" ]; then
    mkdir -p "$(dirname "$UNIT")"
    printf '[Slice]\nCPUWeight=50\n' >"$UNIT"
    systemctl --user daemon-reload
  fi
  RUNWRAP=(systemd-run --user --scope --quiet --collect -p CPUWeight=100 --)
fi

ferret() { # one busy ferret on core $1
  if [ "$SLICES" = 1 ]; then
    systemd-run --user --scope --quiet --collect --slice=rig_fleet.slice -p CPUWeight=100 -- taskset -c "$1" timeout "$BUSY_S" sh -c 'while :; do :; done' >/dev/null 2>&1 &
    PIDS+=($!)
  else
    taskset -c "$1" timeout "$BUSY_S" sh -c 'while :; do :; done' >/dev/null 2>&1 &
    PIDS+=($!)
  fi
}
if [ "$FERRETS" != 0 ]; then
  for i in $(seq 0 $((FERRETS - 1))); do ferret $((LO + i % NCORES)); done
  sleep 2
  echo "FERRETS|$FERRETS busy ferret(s) over $CORES, slices=$SLICES; load now $(cut -d' ' -f1-3 /proc/loadavg); nice of the loops: $(for p in "${PIDS[@]}"; do ps -o ni= -p "$p" 2>/dev/null | tr -d ' '; done | sort | uniq -c | tr '\n' ' '); the first one is in $(cat "/proc/${PIDS[0]}/cgroup" 2>/dev/null | cut -c1-120)"
fi
if [ "$BUSY_PER_CORE" != 0 ]; then
  for c in $(seq "$((LO + BUSY_SKIP))" "$HI"); do for _ in $(seq 1 "$BUSY_PER_CORE"); do
    nice -n "$BUSY_NICE" taskset -c "$c" timeout "$BUSY_S" sh -c 'while :; do :; done' >/dev/null 2>&1 &
    PIDS+=($!)
  done; done
  sleep 1
  echo "BUSY|$BUSY_PER_CORE loop(s) per core on $CORES, nice $BUSY_NICE; load now $(cut -d' ' -f1-3 /proc/loadavg)"
fi
env "$@" RIG_CELL="$CELL" RIG_OUT="$OUTDIR" "${RUNWRAP[@]}" taskset -c "$CORES" bun packages/plugins/voice/tests/realworld/voice-breaks/breaks.ts 2>&1 | tee "$OUTDIR/stdout.log" | grep -E '^(BREAKS|RESULT)' | cut -c1-260
RC=${PIPESTATUS[0]}
# Only our own loops, by the numbers noted when they were started.
if [ "${#PIDS[@]}" != 0 ]; then kill "${PIDS[@]}" 2>/dev/null; fi
echo "RC|$RC"
echo "RUN|done load=$(cut -d' ' -f1-3 /proc/loadavg) $(date -Is) out=$OUTDIR"
