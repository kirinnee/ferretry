#!/usr/bin/env bash
set -u
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
echo "SMALL|setup|$(hostname) sha=$(git rev-parse --short=10 HEAD~1) libEGL=$(ldconfig -p 2>/dev/null | grep -c libEGL) free=$(df -h /tmp | tail -1 | awk '{print $4}')"
RIG_IDLE_FILE=/tmp/fy-fresh-idle RIG_LABEL=fresh FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-fresh.realworld.test.ts 2>&1 | grep -aE "^SMALL\||^   |\(pass\)|\(fail\)|error:" | cut -c1-2600
