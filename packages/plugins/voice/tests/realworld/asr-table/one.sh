#!/usr/bin/env bash
# Everything on ONE machine: the set and TinyASR's build; each engine alone on the 40 commands (its time, work and memory); Chrome; then all words, until the clock ends it.
[ -s "$RUNNER_TEMP/end" ] || echo $(( $(date +%s) + ${MINUTES:-23} * 60 )) > "$RUNNER_TEMP/end"; END=$(cat "$RUNNER_TEMP/end"); left() { echo $(( END - $(date +%s) )); }; at() { echo "=== $(TZ=America/Los_Angeles date +%H:%M) $*"; }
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
rm -f "$O"/*.json
each() { # <engine> <variant's name> <PAD> <sets>
  case $1 in tiny) PAD=$3 TAG=", $2" tiny "$2.tiny" "$W" en-ru-uk whole4 "$4";; *) PAD=$3 today "$2.$1" "$1" "$4";; esac; }
all() { each "$1" hiss 0.5,0.6,hiss short,clean,accents,far; each "$1" silence 0.5,0.6 clean,accents,far,commands; each "$1" cut 0,0,cut clean,commands; each "$1" behind1 0,1 short; each "$1" behind2 0,2 short; }
(each tiny cut 0,0,cut clean,commands; each tiny behind1 0,1 short; each tiny behind2 0,2 short; each tiny silence 0.5,0.6 clean,accents,far,commands) &
(each tiny hiss 0.5,0.6,hiss short,accents,far,clean) &
(all parakeet-110m) &
wait
all fast
wait
}
tables() {
for v in cut behind1 behind2 hiss silence; do echo "##### $v"; bun table.ts "$SET" $(for e in parakeet-110m tiny fast; do [ -s "$O/$v.$e.json" ] && echo "$O/$v.$e.json"; done) | grep -E -A3 "^### (clean|short|accents|far|commands)"; done
at end
}
"$1" 2>&1 | tee "$O/step-$1.log"; exit "${PIPESTATUS[0]}"
