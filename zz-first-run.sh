#!/usr/bin/env bash
set -u
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
go() { env "$@" RIG_IDLE_FILE=/tmp/fy-first-idle.$$ FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-first.realworld.test.ts 2>&1 | grep -aE "^FIRST\||\(pass\)|\(fail\)|rror: |Cannot|not found" | cut -c1-1700 | fold -w 240; }
go RIG_LABEL=talk
go RIG_LABEL=both RIG_BOTH=1
go RIG_LABEL=bothdone RIG_BOTH=1 RIG_WAIT_REPLY=1
