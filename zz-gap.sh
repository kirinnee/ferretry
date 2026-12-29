#!/usr/bin/env bash
# Throwaway rig: the hard order twice on this build.
set -u
R=packages/plugins/voice/daemon/lib/reply/catalog.ts
build() { COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1; }
one() { # <label> [VAR=value ...]
  local label="$1"; shift
  echo "M|$label load $(cut -d' ' -f1-3 /proc/loadavg)"
  env "$@" RIG_LABEL="$label" RIG_BOTH=1 RIG_WAIT_REPLY=1 RIG_SHORT=1 RIG_IDLE_FILE=/tmp/fy-first-idle.$$ FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline timeout 900 bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-ten.realworld.test.ts 2>&1 | grep -aE "^FIRST\||\(pass\)|\(fail\)|rror: |Cannot|not found" | grep -av "voice.stream.context" | cut -c1-900 | fold -w 240
}
if grep -q "Math.min(8, available - 1, wanted)" $R; then
  cp $R /tmp/ranee-cat.$$
  for th in 8 4; do cp /tmp/ranee-cat.$$ $R; sed -i "s/Math.min(8, available - 1, wanted)/Math.min($th, available - 1, wanted)/" $R; build; for n in 1 2; do touch /tmp/fy-hold; one "public39-t$th-$n" RIG_ORDER=1; done; done
else
  build; for n in 1 2; do touch /tmp/fy-hold; one "vinh-t4-$n" RIG_ORDER=1; done
fi
rm -f /tmp/fy-hold
