#!/usr/bin/env bash
set -u
D=$(mktemp -d); curl -sSfL --retry 3 http://download.tensorflow.org/data/speech_commands_test_set_v0.02.tar.gz | tar xz -C "$D" ./stop; ls "$D/stop" | wc -l
RIG_STOPS=$(ls "$D"/stop/*.wav | awk 'NR%60==7' | head -4 | tr '\n' ' '); export RIG_STOPS; echo "$RIG_STOPS"
[ -x "$HOME/.cache/ferretry/codex/0.170.0/codex" ] || bun scripts/ci/pin-codex.ts > /dev/null; export REAL_CODEX=$HOME/.cache/ferretry/codex/0.170.0/codex
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline bun test --config=bunfig.realworld.toml --timeout 2400000 packages/app/tests/realworld/zz-call-codex.realworld.test.ts 2>&1 | grep -aE "^SEE|\(pass\)|\(fail\)|rror: |Cannot|not found|[0-9]+ (pass|fail)" | cut -c1-3000
