#!/usr/bin/env bash
# Throwaway: both helpers of the compiled daemon really at work.
set -u
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
export RIG_FYD=$PWD/dist/bin/fyd-linux-x64-baseline
T=packages/plugins/mcp/tests/integration/wrapper-process.test.ts
bun -e '
const f = process.argv[1]; let t = await Bun.file(f).text();
const swap = (a, b) => { if (t.split(a).length !== 2) throw new Error("rig: " + a); t = t.replace(a, () => b); };
swap("Bun.spawn([process.execPath, fileURLToPath(MCP_WRAPPER_URL)], {", "Bun.spawn([process.env.RIG_FYD!, \"--plugin-child\", \"mcp-wrapper\"], {");
swap("\"method\":\"tools/list\"}", "\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"echo\",\"arguments\":{\"word\":\"hello\"}}}");
await Bun.write(f, t);' $T
git diff --stat; grep -n "plugin-child\|tools/call" $T | cut -c1-160
bun test --config=bunfig.int.toml --timeout 60000 $T 2>&1 | grep -aE "\((pass|fail)\)|^ *[0-9]+ (pass|fail|skip)$|rror:|Expected|Received" | sed 's/^/W|mcp|/'
one() { # <label> [VAR=value ...]
  local label="$1"; shift
  env "$@" RIG_LABEL="$label" RIG_BOTH=1 RIG_WAIT_REPLY=1 RIG_SHORT=1 RIG_MINUTES=1 RIG_IDLE_FILE=/tmp/fy-first-idle.$$ FY_VOICE_E2E_FYD=$RIG_FYD timeout 900 bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-ten.realworld.test.ts 2>&1 | grep -aE "^FIRST\||\(pass\)|\(fail\)|rror: |Cannot|not found" | grep -av "voice.stream.context" | cut -c1-400 | sed "s/^/W|$label|/"
}
one fast; one small RIG_ENGINE=google-small
