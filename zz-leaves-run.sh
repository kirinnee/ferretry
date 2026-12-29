#!/usr/bin/env bash
set -u
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
RIG_IDLE_FILE=/tmp/fy-leaves-idle.$$ RIG_LABEL=leaves FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-leaves.realworld.test.ts 2>&1 | grep -aE "^LEAVES\||\(pass\)|\(fail\)|rror: |Cannot|not found|[0-9]+ fail" | cut -c1-1800
