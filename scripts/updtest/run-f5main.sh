#!/usr/bin/env bash
# run-f5main.sh <treeKey> <rc|normal> <runName>: f5main.ts (what the person sees at 390 px). Same shape as run-f5.sh.
set -u
KEY=$1; VAR=$2; NAME=$3
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest} UT_TREE_KEY=$KEY UT_SMOKE=${UT_SMOKE:-0} UT_ONLY=${UT_ONLY:-} UT_FORM=${UT_FORM:-}
export UT_ROOT=$UT_TREES/runs/$NAME UT_PORT=7457 UT_VARIANT=$VAR UT_FAKE_FROM=$KEY UT_TERM=xterm-256color UT_SH=dash
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT"; exit 2; }
mkdir -p "$UT_ROOT"
exec > >(tee "$UT_ROOT/report.txt") 2>&1
SHA=$(git -C "$UT_TREES/wt-$KEY" rev-parse HEAD)
CBB=${UT_CB_BASE:-$UT_TREES/cbin}
export UT_CB_TEST=$CBB/$SHA-test UT_CB_VAR=$CBB/$SHA-$VAR
for d in "$UT_CB_TEST" "$UT_CB_VAR"; do [ -x "$d/fyd" ] || { echo "no compiled build in $d"; exit 3; }; if [ -f "$d/BUILT-FROM-SHA" ] && [ "$(cat "$d/BUILT-FROM-SHA")" != "$SHA" ]; then echo "REFUSED: $d was built from $(cat "$d/BUILT-FROM-SHA"), not $SHA"; exit 5; fi; done
echo "##### F5 MAIN $NAME base=$SHA variant=$VAR"
cd "$UT_TREES/wt-$KEY" && flock /tmp/ut-7457.lock bash -c 'if ss -ltn 2>/dev/null | grep -q ":7457 "; then echo "PORT 7457 IS BUSY"; exit 4; fi; exec direnv exec . bun test --timeout 3000000 "$0"'  "$HERE/f5main.test.ts" 2>&1 | grep -a --line-buffered -v '^direnv'
echo "exit ${PIPESTATUS[0]}"
