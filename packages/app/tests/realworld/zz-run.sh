#!/usr/bin/env bash
# The whole Express walk against a stand-in company, on a server: right key, wrong key, no money, too busy, slow.
set -u
cd "$(dirname "$0")/../.." || exit 1
XS=$(mktemp -d /tmp/xw-XXXX)
export XS
mkdir -p "$XS/bin" "$XS/site"
for tool in bash curl git tmux; do ln -s "$(command -v "$tool")" "$XS/bin/$tool"; done
bun tests/realworld/zz-standin.ts >"$XS/standin.log" 2>&1 &
standin=$!
bun test --timeout 900000 ./tests/realworld/zz-site.test.ts 2>&1 | tail -5
for mode in ok bad poor busy slow; do
  echo "=== $mode"
  : >"$XS/standin.log"
  WALK="$mode 390x844 light" timeout 600 bun test --timeout 900000 ./tests/realworld/zz-walk.test.ts 2>&1 | cut -c1-900 | tail -30
  echo "--- asked of the company"
  cut -d' ' -f2- "$XS/standin.log" | sort | uniq -c
done
kill -TERM "$standin"
case "$XS" in /tmp/xw-[A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9]) rm -r -- "$XS" ;; esac
echo "WALKS DONE"
