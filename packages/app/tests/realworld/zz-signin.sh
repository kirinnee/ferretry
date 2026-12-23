#!/usr/bin/env bash
set -u
cd "$(dirname "$0")/../.." || exit 1
XS=$(mktemp -d /tmp/xg-XXXX); export XS; export SPORT=58423; mkdir -p "$XS/bin" "$XS/site"
for tool in bash curl git tmux jq; do ln -s "$(command -v "$tool")" "$XS/bin/$tool"; done
bun tests/realworld/zz-standin.ts >"$XS/standin.log" 2>&1 & standin=$!
(mkdir "$XS/cc" && cd "$XS/cc" && echo '{"name":"m","private":true}' >package.json && bun add --trust @anthropic-ai/claude-code@2.1.353 2>&1 | tail -1); CC=$(readlink -f "$XS/cc/node_modules/.bin/claude"); export CC
trap 'kill -TERM "$standin" 2>/dev/null; for p in /proc/[0-9]*; do case "$(readlink "$p/cwd" 2>/dev/null)" in "$XS"|"$XS"/*) kill -TERM "${p#/proc/}" ;; esac; done' EXIT TERM
bun test --timeout 900000 ./tests/realworld/zz-site.test.ts 2>&1 | tail -4
fake="$PWD/../plugins/logins/tests/support/fake-claude-tui.sh"; chmod +x "$fake"
for who in real fake; do for size in 1280x800 390x844; do echo "=== $who $size"; [ "$who" = fake ] && export CC="$fake" FAKE_CC=1; WALK="ok $size light" PICS="$KEEP_AT/$who-$size" timeout 400 bun test --timeout 900000 ./tests/realworld/zz-signin.test.ts 2>&1 | cut -c1-900 | tail -40; done; done
kill -TERM "$standin"; sleep 2
case "$XS" in /tmp/xg-[A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9]) rm -r -- "$XS" ;; esac
echo "PAGES DONE"
