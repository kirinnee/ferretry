#!/usr/bin/env bash
set -u
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -2
ls dist/bin | head; mkdir -p zz-bin
for p in dist/bin/*-linux-x64-baseline; do n=$(basename "$p" -linux-x64-baseline); cp "$p" "zz-bin/$n"; done; ls zz-bin
H=$PWD/zz-home; mkdir -p "$H/.cache"
for d in ms-playwright puppeteer; do [ -d "$HOME/.cache/$d" ] && ln -sfn "$HOME/.cache/$d" "$H/.cache/$d"; done
FY_WALK_FY=$PWD/zz-bin/fy FY_WALK_FYD=$PWD/zz-bin/fyd HOME=$H FY_RELAY_DIRECTORY_ORIGIN=off bun test --config=bunfig.realworld.toml --timeout 1200000 packages/app/tests/realworld/zz-model-in-chat.realworld.test.ts 2>&1 | grep -E "^PROOF\||^WALK\||\(pass\)|\(fail\)|rror:" | cut -c1-3000
