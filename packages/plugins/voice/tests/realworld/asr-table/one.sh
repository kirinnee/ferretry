#!/usr/bin/env bash
# Everything on ONE machine: the set and TinyASR's build; each engine alone on the 40 commands (its time, work and memory); Chrome; then all words, until the clock ends it.
[ -s "$RUNNER_TEMP/end" ] || echo $(( $(date +%s) + ${MINUTES:-40} * 60 )) > "$RUNNER_TEMP/end"; END=$(cat "$RUNNER_TEMP/end"); left() { echo $(( END - $(date +%s) )); }; at() { echo "=== $(TZ=America/Los_Angeles date +%H:%M) $*"; }
T="$RUNNER_TEMP"; HERE="$GITHUB_WORKSPACE/packages/plugins/voice/tests/realworld/asr-table"; O="$T/out"; SET="$T/set"; M="$T/tiny/models"; mkdir -p "$O"
smoke() {
npm i -g bun@1.4.4 2>&1 | tail -1; cd "$GITHUB_WORKSPACE" && HUSKY=0 bun install --frozen-lockfile 2>&1 | tail -1; cd "$HERE" && bun browser.ts --build
}
make() {
(sudo apt-get update && sudo apt-get install -y ffmpeg libegl1 libgles2) >/dev/null 2>&1; npm i -g bun@1.4.4 2>&1 | tail -1; cd "$GITHUB_WORKSPACE" && HUSKY=0 bun install --frozen-lockfile 2>&1 | tail -1; nproc; free -m | sed -n 2p
at "TinyASR's build and the set"
(
  git init -q "$T/tiny"; cd "$T/tiny" || exit 1; git remote add origin https://github.com/dkaraush/tinyasr.git; git fetch -q --depth 1 --filter=blob:none origin c2e03f26442ab2e4b9e14c3919a85eede2f86d84
  git sparse-checkout set --no-cone '/*' '!/checkpoints' '!/models/*' '/models/en-ru-uk.tzf.gz' '/models/en-es-it-pt.tzf.gz' '/models/fr-de.tzf.gz' '/models/silero_vad.onnx.gz' '/models/tinylid.bin.gz'; git checkout -q FETCH_HEAD; git rev-parse HEAD
  sha256sum models/*.gz web/*.wasm; rustup target add wasm32-unknown-unknown 2>&1 | tail -1; rustc --version; cargo rustc --release --features c-api --lib --crate-type cdylib --offline 2>&1 | tail -1
  cd web/wasm || exit 1; for f in simd128 relaxed-simd; do X="-C target-feature=+simd128"; [ "$f" = relaxed-simd ] && X="$X,+relaxed-simd"; RUSTFLAGS="$X" cargo build --release --target wasm32-unknown-unknown --target-dir "$T/t-$f" 2>&1 | tail -1; cp "$T/t-$f/wasm32-unknown-unknown/release/tinyasr_web.wasm" "$T/$f.wasm"; done
  ls -l "$T"/*.wasm "$T/tiny/web"/*.wasm "$T/tiny/target/release/libtinyasr.so"; sha256sum "$T"/*.wasm
) > "$O/build.log" 2>&1 &
cd "$HERE" || exit 1; bun count.ts || exit 1; wait; jq length "$SET/set.json"; cp "$T/saved/"*.json "$O/" 2>/dev/null; rm -f "$O/today-fast.json"; tail -40 "$O/build.log" | cut -c1-200; [ -s "$SET/set.json" ] && [ -s "$O/today-parakeet-110m.json" ] && [ -s "$T/simd128.wasm" ]
}
cd "$HERE" || exit 1
W="$T/simd128.wasm"; R="$T/relaxed-simd.wasm"; SO="$T/tiny/target/release/libtinyasr.so"; EN=commands,short,nothing,accents,clean,far,fleurs,noisy,room
run() { local name=$1; shift; [ "$(left)" -gt 60 ] || { echo "$name: no time left"; return; }; timeout "$(left)" bun "$@" > "$O/$name.log" 2>&1; echo "$(TZ=America/Los_Angeles date +%H:%M) $name rc=$? $(tail -1 "$O/$name.log" | cut -c1-260)"; }
tiny() { run "$1" run-tinyasr.ts "$SET" "$M" "$2" "$O/$1.json" "$3" "$4" "$5"; }
today() { run "$1" run-today.ts "$SET" "$T/engine-$2" "$O/$1.json" "$2" ${3:+"$3"}; }
native() { run "$1" run-tiny-native.ts "$SET" "$M" "$SO" "$O/$1.json" en-ru-uk "$2" "$3" commands; }
alone() {
at "each engine ALONE on the 40 commands"
for e in fast parakeet-110m google-small google; do today "alone-$e" "$e" commands; done
tiny alone-tiny-whole4 "$W" en-ru-uk whole4 commands; tiny alone-tiny-whole1 "$W" en-ru-uk whole1 commands; tiny alone-tiny-live "$W" en-ru-uk live commands; tiny alone-tiny-relaxed "$R" en-ru-uk whole4 commands; native alone-native-1 whole4 1; native alone-native-4 whole4 4; native alone-native-live live 4
A="$O/alone-fast.json"; for f in "$O"/alone-*.json; do [ "$f" = "$O/alone-fast.json" ] || A="$A $f"; done; bun table.ts "$SET" $A 2>&1 | cut -c1-400
}
chrome() {
set -o pipefail
at "Chrome"
CHROME="$(command -v google-chrome)"; [ -n "$CHROME" ] || { (cd /tmp && timeout 300 npx -y playwright@1.62.1 install --with-deps chromium 2>&1 | tail -1); CHROME="$(ls -d ~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome | head -1)"; }; export CHROME; "$CHROME" --version
timeout 1700 bun browser.ts "$SET" "$M" "$W" "$O/chrome.json" 4,1 2>&1 | cut -c1-900
}
words() {
at "all words"
(today today-fast fast clean,accents,short,nothing,commands,german,spanish,mixed,noisy,room,fleurs,far; today today-google-small-room google-small room) &
(tiny de-told "$W" fr-de whole4 german; tiny es-told "$W" en-es-it-pt whole4 spanish; tiny found "$W" x found short,accents,german,spanish,mixed; tiny ru-hints "$W" en-ru-uk hints commands,clean) &
(tiny ru-whole4-rest "$W" en-ru-uk whole4 noisy,room,fleurs; tiny ru-live "$W" en-ru-uk live commands,short,accents) &
(today today-google google clean,accents,short,nothing,commands,noisy) &
wait
}
tables() {
at "the tables (words from here; times from the part where each was alone)"
rest() { ls "$O"/*.json | grep -vE "/alone-|chrome|/$1\.json"; }
echo "##### FOR A CALL: against today's fast engine"; bun table.ts "$SET" "$O/today-fast.json" $(rest today-fast)
echo "##### FOR DICTATION: against Parakeet 110M"; bun table.ts "$SET" "$O/today-parakeet-110m.json" $(rest today-parakeet-110m)
at end
}
"$1" 2>&1 | tee "$O/step-$1.log"; exit "${PIPESTATUS[0]}"
