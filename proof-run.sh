export FY_RELAY_DIRECTORY_ORIGIN=off
set -eu
mkdir -p /home/kirin/rig-empty-models
[ -f .rig-patched ] || { bun plant-helper.ts; bun patch-accept.ts; touch .rig-patched; }
[ -f .rig-patched4461 ] || { bun patch-4461.ts; touch .rig-patched4461; }
[ -f .rig-patchedfake ] || { bun patch-fake.ts; touch .rig-patchedfake; }
[ -d /home/kirin/voice-models-native ] || cp -r /home/kirin/voice-models /home/kirin/voice-models-native
MODELS=/home/kirin/voice-models-native bun fetch-models.ts 2>&1 | tail -3
NG=/home/kirin/voice-models-ng-run-$$
if [ -n "${RIG_GOOGLE:-}" ]; then NG=/home/kirin/voice-models-native; else cp -rl /home/kirin/voice-models-native "$NG"; fi
[ -n "${RIG_GOOGLE:-}" ] || find "$NG" \( -name 'libmediapipe*' -o -name '*.litertlm' \) -delete
if [ -n "${RIG_NOSPEECH:-}" ]; then NG=/home/kirin/rig-empty-models; fi
echo "MODELS|no-google copy: $(find "$NG" -type f | wc -l) files, google files left: $(find "$NG" \( -name 'libmediapipe*' -o -name '*.litertlm' \) | wc -l)"
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
BURN=""
if [ -n "${RIG_BURN:-}" ]; then for b in $(seq 1 "$RIG_BURN"); do nice -n 5 timeout 900 sh -c 'while :; do :; done' & BURN="$BURN $!"; done; echo "BURN|started $RIG_BURN busy loops: $BURN"; fi
echo "PROOF|sha=$(git rev-parse --short HEAD) width=${RIG_WIDTH:-1280} host=$(hostname) load=$(cut -d' ' -f1-3 /proc/loadavg)"
FY_VOICE_E2E_MODELS=$NG FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline RIG_MODE=${RIG_MODEP:-mute,twice,proof} RIG_ONLYMUTE=${RIG_ONLYMUTE:-} RIG_WIDTH=${RIG_WIDTH:-1280} bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-proof.realworld.test.ts 2>&1 | grep -E "^(R4461C|R4584|R4508S|R4508|R4461|R4471|SHEET|R4469|R4462|R4465|MODELS|DECIDE|PROOF|MUTE|TWICE|DEAF|WIRE|NOLISTEN|STARTED|START|BAR|SETUP)\||\(pass\)|\(fail\)|error:" | cut -c1-6000 || true
if [ -n "${RIG_SHEET:-}" ]; then bun sheet.ts "${RIG_ROUNDDIR:-/home/kirin/rig-round}" "$(echo "${RIG_BASE:-sha}" | cut -c1-10)" "${RIG_WIDTH:-1280}" || true; fi
for p in $BURN; do kill -TERM $p 2>/dev/null || true; done
