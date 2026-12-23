#!/usr/bin/env bash
# The owner's two hooks, stand-ins only, on a server. Ends and removes everything it makes.
set -u
ROOT=$(cd "$(dirname "$0")/../../../.." && pwd); cd "$ROOT" || exit 1
export SPORT=58419; XS=$(mktemp -d /tmp/xk-XXXX); export XS; mkdir -p "$XS/bin"
for tool in bash curl git tmux direnv; do p=$(command -v "$tool" || ls "/home/kirin/.nix-profile/bin/$tool"); ln -s "$(readlink -f "$p")" "$XS/bin/$tool"; done
bun packages/app/tests/realworld/zz-standin.ts >"$XS/standin.log" 2>&1 & standin=$!
trap 'kill -TERM "$standin" 2>/dev/null; for p in /proc/[0-9]*; do case "$(readlink "$p/cwd" 2>/dev/null)" in "$XS"|"$XS"/*) kill -TERM "${p#/proc/}" ;; esac; done' EXIT TERM
V=2.1.353; mkdir -p "$XS/cc"; (cd "$XS/cc" && echo '{"name":"m","private":true}' >package.json && bun add --trust "@anthropic-ai/claude-code@$V" 2>&1 | tail -1)
CC=$(readlink -f "$XS/cc/node_modules/.bin/claude"); echo "=== Claude Code $("$CC" --version)"
timeout 900 bun packages/app/tests/realworld/zz-hooks2.ts "$XS/r" "$ROOT" "$CC" 2>&1 | cut -c1-900
kill -TERM "$standin"; sleep 3
case "$XS" in /tmp/xk-[A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9]) rm -r -- "$XS" ;; esac
echo "PROOF DONE"
