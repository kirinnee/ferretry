#!/usr/bin/env bash
# The Express walk against a stand-in company with the real Claude Code, on a server. Ends and removes what it makes; keeps only the pictures.
set -u
cd "$(dirname "$0")/../.." || exit 1
XS=$(mktemp -d /tmp/xw-XXXX)
export XS
mkdir -p "$XS/bin" "$XS/site"
for tool in bash curl git tmux; do ln -s "$(command -v "$tool")" "$XS/bin/$tool"; done
bun tests/realworld/zz-standin.ts >"$XS/standin.log" 2>&1 &
standin=$!
trap 'kill -TERM "$standin" 2>/dev/null; for p in /proc/[0-9]*; do case "$(readlink "$p/cwd" 2>/dev/null)" in "$XS"/*) kill -TERM "${p#/proc/}" ;; esac; done' EXIT TERM
bun test --timeout 900000 ./tests/realworld/zz-site.test.ts 2>&1 | tail -5
one() { # name, key, size, reload
  echo "=== $1"
  : >"$XS/standin.log"
  WALK="$2 $3 light" RELOAD="$4" SKIP=1 PICS="$KEEP_AT/$1" timeout 600 bun test --timeout 900000 ./tests/realworld/zz-walk.test.ts 2>&1 | cut -c1-900 | tail -90
  echo "--- asked of the company"
  cut -d' ' -f2- "$XS/standin.log" | sort | uniq -c
}
for w in $WALKS; do case "$w" in
  ok390) one ok-390 ok 390x844 0 ;; ok1280) one ok-1280 ok 1280x800 0 ;;
  bar390) BAR=1 one bar-390 poor 390x844 0 ;;
  poor390) one poor-390 poor 390x844 0 ;; poor1280) one poor-1280 poor 1280x800 0 ;;
  bad390) one bad-390 bad 390x844 0 ;; bad1280) one bad-1280 bad 1280x800 0 ;;
  reload390) one reload-390 slow 390x844 1 ;; reload1280) one reload-1280 slow 1280x800 1 ;;
esac; done
kill -TERM "$standin"
case "$XS" in /tmp/xw-[A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9]) sleep 2; rm -r -- "$XS" ;; esac
echo "WALKS DONE"
