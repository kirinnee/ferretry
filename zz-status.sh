#!/usr/bin/env bash
set -u
H=$PWD/zz-home; mkdir -p "$H/.cache" "$WALK_SHOTS"
for d in ms-playwright puppeteer; do [ -d "$HOME/.cache/$d" ] && ln -sfn "$HOME/.cache/$d" "$H/.cache/$d"; done
HOME=$H FY_RELAY_DIRECTORY_ORIGIN=off bun test --config=bunfig.realworld.toml --timeout 1200000 packages/app/tests/realworld/zz-status.realworld.test.ts 2>&1 | grep -E "^WALK\||\(pass\)|\(fail\)|rror" | cut -c1-2600
