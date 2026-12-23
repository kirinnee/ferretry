#!/usr/bin/env bash
# Real ferrets, real Claude Code (two versions), stand-in company; ends and removes everything it makes.
set -u
ROOT=$(cd "$(dirname "$0")/../../../.." && pwd); cd "$ROOT" || exit 1
XS=$(mktemp -d /tmp/xo-XXXX); export XS
mkdir -p "$XS/bin"; for tool in bash curl git tmux; do ln -s "$(command -v "$tool")" "$XS/bin/$tool"; done
sed -e "s#console.log('   model', b.model);#console.log('   model', b.model + ((r.headers.get('anthropic-beta') ?? '').includes('context-1m') ? ' +1M' : ''));#" packages/app/tests/realworld/zz-standin.ts >"$XS/standin.ts"
bun "$XS/standin.ts" >"$XS/standin.log" 2>&1 & standin=$!
trap 'kill -TERM "$standin" 2>/dev/null; for p in /proc/[0-9]*; do case "$(readlink "$p/cwd" 2>/dev/null)" in "$XS"|"$XS"/*) kill -TERM "${p#/proc/}" ;; esac; done' EXIT TERM
git worktree add --detach "$XS/base" "$OWN_BASE" 2>&1 | tail -1 && (cd "$XS/base" && bun install --frozen-lockfile 2>&1 | tail -1; [ -x scripts/local/gen.sh ] && ./scripts/local/gen.sh >/dev/null 2>&1; true)
for V in 2.1.353 2.1.357; do
  mkdir -p "$XS/cc-$V"; (cd "$XS/cc-$V" && echo '{"name":"m","private":true}' >package.json && bun add --trust "@anthropic-ai/claude-code@$V" 2>&1 | tail -1)
  CC=$(readlink -f "$XS/cc-$V/node_modules/.bin/claude"); echo "=== Claude Code $("$CC" --version)"
  timeout 900 bun packages/app/tests/realworld/zz-own.ts "$XS/r-$V" "$ROOT" "$XS/base" "$CC" 2>&1 | cut -c1-600
done
kill -TERM "$standin"; git worktree remove --force "$XS/base"
case "$XS" in /tmp/xo-[A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9]) sleep 3; rm -r -- "$XS" ;; esac
echo "BOTH DONE"
