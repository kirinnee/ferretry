#!/usr/bin/env bash
set -u
mkdir -p /home/kirin/runs/marlowe-realdl
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
RIG_SHOTS=/home/kirin/runs/marlowe-realdl RIG_LABEL=dl FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-realdl.realworld.test.ts 2>&1 | grep -aE "^REALDL\||\(pass\)|\(fail\)|rror: |Cannot|not found|[0-9]+ (pass|fail)" | cut -c1-1400
