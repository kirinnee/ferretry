#!/usr/bin/env bash
# Do single short words get lost in a call when the room or the microphone is not quite silent? ONE machine.
T="$RUNNER_TEMP"; HERE="$GITHUB_WORKSPACE/packages/plugins/voice/tests/realworld/asr-table"; O="$T/out"; SND="$T/sounds"; mkdir -p "$O"; at() { echo "=== $(TZ=America/Los_Angeles date +%H:%M) $*"; }
make() {
  npm i -g bun@1.4.4 2>&1 | tail -1; cd "$GITHUB_WORKSPACE" && HUSKY=0 bun install --frozen-lockfile 2>&1 | tail -1; nproc
  curl -sfL --retry 5 "https://zenodo.org/records/1227121/files/OOFFICE_16k.zip?download=1" -o "$T/room.zip" && echo "7b61cc2d182d5a654cb9c3101ddd4041  $T/room.zip" | md5sum -c && unzip -o -q "$T/room.zip" OOFFICE/ch01.wav -d "$T" || return 1
  cd "$HERE" && bun sounds.ts "$T/set" "$T/OOFFICE/ch01.wav" "$SND" || return 1
  (cd "$SND" && find . -name '*.wav' | LC_ALL=C sort | xargs sha256sum | sha256sum | tee "$O/SUMS"); grep -q db5c1bc2c5da842cb14da5ba38e91bec2eb0559f054d600dab1f12b8e63ec2d3 "$O/SUMS" && echo "the sounds are the same as at home"
  (cd /tmp && timeout 300 npx -y playwright@1.62.1 install --with-deps chromium 2>&1 | tail -1); sudo ln -sf "$(ls -d ~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome | head -1)" /usr/local/bin/chromium; chromium --version
}
road() { at "$1 $2 $3"; timeout "$4" bun road.ts "$SND/call" "$T/engine-$1" "$O/road-$1-$2.json" "$1" "$2" "$3" 4 2>&1 | cut -c1-400; [ -s "$O/road-$1-$2.json" ] && bun road-table.ts "$O/road-$1-$2.json"; }
call() { road fast feed bare,hiss60,room60,room45 900; [ -s "$O/road-fast-feed.json" ]; }
engine() {
  for e in fast parakeet-110m google-small; do for w in bare silence hiss60 hiss60-silence hiss70 hiss50 room60 room45; do
    [ $e = fast ] || case $w in bare | hiss60 | room60 | room45) ;; *) continue ;; esac
    timeout 300 bun run-today.ts "$SND/$w" "$T/engine-$e" "$O/alone-$e.$w.json" "$e" short,accents > "$O/alone-$e.$w.log" 2>&1 || tail -3 "$O/alone-$e.$w.log"
    [ -s "$O/alone-$e.$w.json" ] && jq --arg w "$w" '.engine += ", " + $w' "$O/alone-$e.$w.json" > "$O/x" && mv "$O/x" "$O/alone-$e.$w.json"
  done; done
  for e in fast parakeet-110m google-small; do at "$e ALONE, each against its own bare one"; bun table.ts "$SND/bare" "$O/alone-$e.bare.json" $(ls "$O"/alone-$e.*.json | grep -v "\.bare\.") | grep -E " wrong |^### (short|accents)" | cut -c1-330; done
}
chrome() { road fast chrome bare,hiss60,room45 900; }
others() { road google-small feed bare,hiss60,room45 900; }
cd "$HERE" || exit 1
"$1" 2>&1 | tee "$O/step-$1.log"; exit "${PIPESTATUS[0]}"
