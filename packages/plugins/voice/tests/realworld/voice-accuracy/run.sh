#!/usr/bin/env bash
# Runs one harness script in its OWN systemd scope (never app.slice / ferretry_fleet.slice), niced, with the native engine:
#   ./run.sh engine-run.ts <clipDir> [conditions]   |   ./run.sh browser-run.ts <clipDir> <label>   |   ./run.sh clips.ts <outDir>
# FY_VOICE_ENGINE_DIR: the speech files (one per role). install() REWRITES this folder to this commit's pins (and deletes a native
# library that will not start), so give it a private folder: a path under /tmp/claude-1000/vc-native-bench is refused by every script
# (private-engines.ts), and a bare `bun <script>` with none set allocates a fresh mkdtemp folder. FY_NATIVE_LD: a folder holding libstdc++.so.6.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
: "${FY_VOICE_ENGINE_DIR:=/tmp/claude-1000/c59-acc/speech}"
: "${FY_REPLY_VOICE_DIR:=/tmp/claude-1000/c59-acc/reply}"
if [[ -z ${FY_NATIVE_LD:-} ]]; then
  FY_NATIVE_LD="$(dirname "$(find /nix/store -maxdepth 4 -path '*-gcc-1[45]*-lib/lib/libstdc++.so.6' 2>/dev/null | head -1)")"
fi
exec systemd-run --user --scope --slice=voiceacc.slice -q \
  -E FY_VOICE_ENGINE_DIR="$FY_VOICE_ENGINE_DIR" -E FY_REPLY_VOICE_DIR="$FY_REPLY_VOICE_DIR" -E FY_NATIVE_LD="$FY_NATIVE_LD" \
  nice -n 10 direnv exec "$here" bun "$here/$1" "${@:2}"
