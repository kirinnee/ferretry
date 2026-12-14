#!/usr/bin/env bash
# Runs one harness script in its OWN systemd scope (never app.slice / ferretry_fleet.slice), niced, with the native engine:
#   ./run.sh engine-run.ts <clipDir> [conditions]   |   ./run.sh browser-run.ts <clipDir> <label>   |   ./run.sh clips.ts <outDir>
# FY_VOICE_ENGINE_DIR / FY_REPLY_VOICE_DIR: left unset, every run gets FRESH private folders (private-engines.ts allocates them; the
# engine is fetched again). install() REWRITES an engine folder to this commit's pins (and deletes a native library that will not
# start), so a folder you name yourself must be private: its canonical destination under /tmp/claude-1000/vc-native-bench (a symlink
# into it, a folder that does not exist yet) is refused by every script. FY_NATIVE_LD: a folder holding libstdc++.so.6.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
if [[ -z ${FY_NATIVE_LD:-} ]]; then
  FY_NATIVE_LD="$(dirname "$(find /nix/store -maxdepth 4 -path '*-gcc-1[45]*-lib/lib/libstdc++.so.6' 2>/dev/null | head -1)")"
fi
exec systemd-run --user --scope --slice=voiceacc.slice -q \
  -E FY_NATIVE_LD="$FY_NATIVE_LD" \
  nice -n 10 direnv exec "$here" bun "$here/$1" "${@:2}"
