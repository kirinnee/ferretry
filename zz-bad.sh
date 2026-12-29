#!/usr/bin/env bash
# Throwaway: the small Google with the light child, until one call is bad.
set -u
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
for n in 1 2 3 4 5 6; do
  env RIG_ENGINE=google-small RIG_MINUTES=1 RIG_QUEUE=1 RIG_LABEL="call-$n" RIG_BOTH=1 RIG_WAIT_REPLY=1 RIG_SHORT=1 RIG_IDLE_FILE=/tmp/fy-first-idle.$$ FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline timeout 900 bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-ten.realworld.test.ts > b.log 2>&1
  grep -aE "^FIRST\|" b.log | grep -aE "both sentences|TURN |MINUTE [0-9]|stream.sent|END" | cut -c1-760
  grep -aE "^FIRST.*stream.sent" b.log | grep -qE '"sendMs":(1[0-9]|20)[0-9]{3}' && break
done
