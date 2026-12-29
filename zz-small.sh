#!/usr/bin/env bash
# Throwaway: the small Google with the light child, without it, and with a stand-in that clears its screen.
set -u
F=packages/core/kernel/host/plugin-child.ts; K=packages/app/tests/realworld/bad-network/fake-claude.sh
build() { COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1; }
one() { # <label>
  env RIG_ENGINE=google-small RIG_MINUTES=1 RIG_QUEUE=1 RIG_LABEL="$1" RIG_BOTH=1 RIG_WAIT_REPLY=1 RIG_SHORT=1 RIG_IDLE_FILE=/tmp/fy-first-idle.$$ FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline timeout 900 bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-ten.realworld.test.ts 2>&1 | grep -aE "^FIRST\||\(fail\)|rror: |Cannot" | grep -aE "TURN |MINUTE [0-9]|WRONG|OK |stream.sent|engine.loaded|END|fail|rror|Cannot" | cut -c1-330
}
build; one with-1; cp $K /tmp/k.$$; sed -i "s/  printf 'working\\\\n> '/  printf '\\\\033[2J\\\\033[Hworking\\\\n> '/" $K; echo "FIRST|patch|$(git diff --stat -- $K | tail -1) $(tail -4 $K | head -1)"; one with-clear; cp /tmp/k.$$ $K
git show 91848da715b0cc38006deb806720d13ae8e8fc7a:$F > $F; echo "FIRST|patch|$(git diff --stat -- $F | tail -1)"; build; one without-1; one without-2; git checkout -q -- $F; build; one with-2
