#!/usr/bin/env bash
# THROWAWAY: a real voice call with the REAL Claude Code program in the pane; the model behind it is a loopback stand-in.
set -u
PORT=7493
mkdir -p zz-claude && cd zz-claude && echo '{"name":"zz","private":true}' > package.json && bun add @anthropic-ai/claude-code-linux-x64@2.1.353 2>&1 | tail -2; cd ..
REAL=$(find "$PWD/zz-claude/node_modules/@anthropic-ai/claude-code-linux-x64" -type f -name 'claude*' -size +50M | head -1)
echo "WORK|setup|real claude: $REAL version=$("$REAL" --version 2>&1 | head -1)"
RP=$PATH
cat > packages/app/tests/realworld/bad-network/fake-claude.sh <<W
#!/bin/sh
export PATH="$RP" ANTHROPIC_BASE_URL="http://127.0.0.1:$PORT" NO_PROXY=127.0.0.1 DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
mkdir -p "\$HOME"
exec "$REAL" "\$@"
W
sed -i "s/permissionMode: auto/permissionMode: skip/" packages/app/tests/realworld/bad-network/talk.ts
cat > /tmp/fy-work-slow.sh <<'W'
#!/bin/sh
# a long test run: one line every second
i=0; while [ "$i" -lt "${1:-60}" ]; do i=$((i+1)); echo "test $i ok"; sleep 1; done; echo finished
W
[ -d /home/kirin/voice-models-native ] || cp -r /home/kirin/voice-models /home/kirin/voice-models-native 2>/dev/null || mkdir -p /home/kirin/voice-models-native
MODELS=/home/kirin/voice-models-native bun zz-fetch-models.ts 2>&1 | tail -1
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
echo "WORK|setup|load=$(cut -d' ' -f1-3 /proc/loadavg)"
RIG_PORT=$PORT FY_VOICE_E2E_MODELS=/home/kirin/voice-models-native FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline timeout 2400 bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-work.realworld.test.ts 2>&1 | grep -E "^WORK\||\(pass\)|\(fail\)|error:" | cut -c1-1800
