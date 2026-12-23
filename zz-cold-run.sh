#!/usr/bin/env bash
# THROWAWAY: RIG_CPUS=<n> RIG_REPEATS=<n> bash zz-small-run.sh
set -u
bun -e '
const f="packages/plugins/voice/daemon/lib/engine/engine.ts";let s=await Bun.file(f).text();
const a="this.cancelIdle = this.parts.clock.after(IDLE_UNLOAD, () => {";if(s.split(a).length!==2)throw new Error("touch");
s=s.replace(a,"this.cancelIdle = this.parts.clock.after(((): typeof IDLE_UNLOAD => { try { return seconds(Number(require(\"node:fs\").readFileSync(\"/tmp/fy-small-idle\",\"utf8\"))/1000); } catch { return IDLE_UNLOAD; } })(), () => {");
await Bun.write(f,s);console.log("patched idle");' || exit 1
git checkout -q -- packages/app/tests/realworld/bad-network/compiled-daemon.ts; bun zz-restart-patch.ts || exit 1
[ -d /home/kirin/voice-models-native ] || cp -r /home/kirin/voice-models /home/kirin/voice-models-native 2>/dev/null || mkdir -p /home/kirin/voice-models-native
MODELS=/home/kirin/voice-models-native bun zz-fetch-models.ts 2>&1 | tail -3
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
FYD=$PWD/dist/bin/fyd-linux-x64-baseline
N=${RIG_CPUS:-2}; NC=$(nproc); LO=$((NC - N)); SET="$LO-$((NC - 1))"
mkdir -p "$PWD/zz-bin"; printf '#!/bin/sh\nexec %s -c %s %s "$@"\n' "$(readlink -f "$(command -v taskset)")" "$SET" "$FYD" > zz-bin/fyd; chmod +x zz-bin/fyd
echo "SMALL|setup|nproc=$NC daemon-on=$SET chrome-and-test-on=0-$((LO - 1)) libEGL=$(ldconfig -p 2>/dev/null | grep -c libEGL) google-files=$(find /home/kirin/voice-models-native -iname '*mediapipe*' | wc -l) load=$(cut -d' ' -f1-3 /proc/loadavg)"
RIG_IDLE_FILE=/tmp/fy-small-idle RIG_LABEL=$RIG_LABEL FY_VOICE_E2E_MODELS=/home/kirin/voice-models-native FY_VOICE_E2E_FYD=$PWD/zz-bin/fyd taskset -c 0-$((LO - 1)) bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-cold.realworld.test.ts 2>&1 | grep -E "^SMALL\||\(pass\)|\(fail\)|error:" | cut -c1-1500
