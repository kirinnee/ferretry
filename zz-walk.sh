#!/usr/bin/env bash
# THROWAWAY: WALK_ONLY=<steps> bash zz-walk.sh
set -u
[ -d /home/kirin/voice-models-native ] || mkdir -p /home/kirin/voice-models-native
MODELS=/home/kirin/voice-models-native bun zz-fetch-models.ts 2>&1 | tail -2
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
FYD=$PWD/dist/bin/fyd-linux-x64-baseline
if [ "${WALK_CPUS:-0}" != 0 ]; then
  NC=$(nproc); mkdir -p zz-bin; printf '#!/bin/sh\nexec %s -c %s %s "$@"\n' "$(readlink -f "$(command -v taskset)")" "$((NC - WALK_CPUS))-$((NC - 1))" "$FYD" > zz-bin/fyd; chmod +x zz-bin/fyd; FYD=$PWD/zz-bin/fyd; echo "WALK|slow|the daemon on $WALK_CPUS processors"
fi
echo "WALK|start|$(git rev-parse HEAD) $(date) load $(cut -d' ' -f1-3 /proc/loadavg)"
FY_RELAY_DIRECTORY_ORIGIN=off FY_VOICE_E2E_MODELS=/home/kirin/voice-models-native FY_VOICE_E2E_FYD=$FYD bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-walk.realworld.test.ts 2>&1 | grep -E "^WALK\||\(pass\)|\(fail\)|error:" | cut -c1-2500
