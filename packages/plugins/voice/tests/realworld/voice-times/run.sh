#!/usr/bin/env bash
# Throwaway: one CPU-count cell set of the times rig, pinned with taskset; prints every trial line (cut in pieces) at the end.
# usage: run.sh <cores list for taskset, e.g. 16-23> <label, e.g. 8> <tag, e.g. nat> [extra env as VAR=value ...]
# RIG_LD=std : the host child may find the system's libstdc++ (a bare Nix shell has none) but NOT libEGL (as on his Ubuntu without it)
# RIG_LD=egl : the same, plus the system's libEGL / libGLESv2 (libEGL present)
set -u
CORES=${1:?}; LABEL=${2:?}; TAG=${3:?}; shift 3
OUTDIR=/home/kirin/rig-times/out-$(date +%m%d-%H%M%S)-$LABEL-$TAG
mkdir -p "$OUTDIR"
echo "RUN|cores=$CORES label=$LABEL tag=$TAG host=$(hostname) load=$(cut -d' ' -f1-3 /proc/loadavg) $(date -Is)"
for a in "$@"; do case $a in RIG_LD=*) LDKIND=${a#RIG_LD=} ;; RIG_SPIN=*) SPIN=${a#RIG_SPIN=} ;; RIG_SPIN_FOR=*) SPINFOR=${a#RIG_SPIN_FOR=} ;; RIG_SPIN_DEBUG=*) SPINDBG=${a#RIG_SPIN_DEBUG=} ;; esac; done
# Spin switches (myracle's threads.md): a config file per switch, named by the cores of this job so jobs on one server do not clash.
CORES_KEY=$(echo "$CORES" | tr ',' '_')
mkdir -p /home/kirin/rig-times/spin
rm -f /home/kirin/rig-times/provider-speech-"$CORES_KEY".txt /home/kirin/rig-times/provider-reply-"$CORES_KEY".txt
case "${SPIN:-none}" in
  nospin) printf 'SessionConfig.session.intra_op.allow_spinning=0\n' > /home/kirin/rig-times/spin/s-"$CORES_KEY".config ;;
  short) printf 'SessionConfig.session.intra_op.spin_duration_us=1000\nSessionConfig.session.intra_op.spin_backoff_max=8\n' > /home/kirin/rig-times/spin/s-"$CORES_KEY".config ;;
  stop) printf 'SessionConfig.session.force_spinning_stop=1\n' > /home/kirin/rig-times/spin/s-"$CORES_KEY".config ;;
esac
if [ "${SPIN:-none}" != none ]; then
  [ "${SPINDBG:-0}" = 1 ] && printf 'DEBUG=1\n' >> /home/kirin/rig-times/spin/s-"$CORES_KEY".config
  echo "SPIN|${SPIN} for ${SPINFOR:-speech}: $(tr '\n' ' ' < /home/kirin/rig-times/spin/s-"$CORES_KEY".config)"
  echo "cpu:/home/kirin/rig-times/spin/s-$CORES_KEY.config" > /home/kirin/rig-times/provider-speech-"$CORES_KEY".txt
  [ "${SPINFOR:-speech}" = both ] && echo "cpu:/home/kirin/rig-times/spin/s-$CORES_KEY.config" > /home/kirin/rig-times/provider-reply-"$CORES_KEY".txt
fi
if [ "${LDKIND:-none}" != none ]; then
  D=/home/kirin/rig-times/ld-$LDKIND
  mkdir -p "$D"
  libs="libstdc++.so.6 libgcc_s.so.1"
  [ "$LDKIND" = egl ] && libs="$libs libEGL.so.1 libGLESv2.so.2 libGLdispatch.so.0 libGL.so.1"
  for l in $libs; do
    for dir in /usr/lib/x86_64-linux-gnu /lib/x86_64-linux-gnu; do
      [ -e "$dir/$l" ] && ln -sf "$dir/$l" "$D/$l" && break
    done
  done
  echo "LD|$LDKIND $(ls "$D" | tr '\n' ' ')"
  export FY_NATIVE_LD=$D
fi
# files are fetched once per server, one job at a time (two jobs installing into one folder break each other)
flock /home/kirin/rig-times/install.lock env "$@" RIG_MODE=probe taskset -c "$CORES" bun packages/plugins/voice/tests/realworld/voice-times/times.ts > "$OUTDIR/probe.log" 2>&1
grep -E "PROBE\|(speech|reply) view" "$OUTDIR/probe.log" | cut -c1-500
# Every job runs on its OWN copy of the model files: two jobs sharing one folder broke each other's downloads (hash mismatch -> the reply voice fell to the built-in one).
WORK=/home/kirin/rig-times/models-$CORES_KEY-$$
mkdir -p "$WORK"
flock /home/kirin/rig-times/install.lock cp -a /home/kirin/voice-models-native/parakeet-tdt-0.6b-v3 /home/kirin/voice-models-native/kokoro-82m-int8 "$WORK"/
export FY_VOICE_ENGINE_DIR="$WORK/parakeet-tdt-0.6b-v3" FY_VOICE_REPLY_DIR="$WORK/kokoro-82m-int8"
env "$@" RIG_CPUS="$LABEL" RIG_TAG="$TAG" RIG_OUT="$OUTDIR" taskset -c "$CORES" bun packages/plugins/voice/tests/realworld/voice-times/times.ts > "$OUTDIR/stdout.log" 2>&1
echo "RC|$?"
case "$WORK" in /home/kirin/rig-times/models-*) rm -rf -- "$WORK" ;; esac
tail -5 "$OUTDIR/stdout.log" | cut -c1-300
grep -E "^(CENSUS|PROBE)\\|" "$OUTDIR/stdout.log" | cut -c1-1800
for f in "$OUTDIR"/trials-*.jsonl; do awk '{s=$0; n=0; while (length(s)>0) {print "JSONL|" NR "|" n "|" substr(s,1,300); s=substr(s,301); n++}}' "$f"; done
echo "RUN|done $(cut -d' ' -f1-3 /proc/loadavg) $(date -Is)"
