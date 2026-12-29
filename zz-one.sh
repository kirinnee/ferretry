#!/usr/bin/env bash
# Throwaway: real calls with the compiled daemon.
set -u
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
FYD=$PWD/dist/bin/fyd-linux-x64-baseline; nproc
printf '#!/bin/sh\nexec %s -c %s %s "$@"\n' "$(command -v taskset)" "${RIG_CPU:-5}" "$FYD" > dist/bin/fyd-held; chmod +x dist/bin/fyd-held
printf '#!/bin/sh\nexec %s -c %s %s "$@"\n' "$(command -v taskset)" "${RIG_TWO:-6,7}" "$FYD" > dist/bin/fyd-two; chmod +x dist/bin/fyd-two
one() { local label="$1" case="$2" bin="$3"; RIG_SHOTS=/home/kirin/runs/ranee-onevoice-shots RIG_LABEL=$label RIG_CASE=$case FY_VOICE_E2E_FYD=$bin timeout 1500 bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-one-voice.realworld.test.ts 2>&1 | grep -aE "^ONE\||\(pass\)|\(fail\)|rror: |Cannot|not found" | cut -c1-900; }
for c in ${RIG_CASES:-fast load slow}; do case $c in slow) one slow slow $PWD/dist/bin/fyd-held ;; two) one two two $PWD/dist/bin/fyd-two ;; *) one $c $c $FYD ;; esac; done
