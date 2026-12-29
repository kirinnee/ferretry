#!/usr/bin/env bash
# Throwaway rig: the very first call on 8 and on 4 processors, then one call of ten minutes, the lock in, replies on 4 threads at most.
set -u
C=packages/plugins/voice/daemon/lib/reply/catalog.ts
sed -i "s/^  return Math.max(1, Math.min(8, available - 1, wanted));/  return Math.max(1, Math.min(4, available - 1, wanted));/" $C
echo "M|start load $(cut -d' ' -f1-3 /proc/loadavg); four threads at most: $(grep -c 'Math.min(4, available' $C) line"
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
one() { # <label> <cores> [VAR=value ...]
  local label="$1" cores="$2"; shift 2
  env "$@" RIG_LABEL="$label" RIG_BOTH=1 RIG_WAIT_REPLY=1 RIG_SHORT=1 RIG_IDLE_FILE=/tmp/fy-first-idle.$$ FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline taskset -c "$cores" bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-ten.realworld.test.ts 2>&1 | grep -aE "^FIRST\||\(pass\)|\(fail\)|rror: |Cannot|not found" | grep -av "voice.stream.context" | cut -c1-900 | fold -w 240
}
for n in 1 2; do one p8-$n 0-7; one p4-$n 0-3; done
one ten 0-31 RIG_MINUTES=10
echo "M|end load $(cut -d' ' -f1-3 /proc/loadavg)"
