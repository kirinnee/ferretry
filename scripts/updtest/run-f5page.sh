#!/usr/bin/env bash
# run-f5page.sh <treeKey> <rc|normal> <runName>: f5page.ts (what the person sees at 390 px). Same shape as run-f5.sh.
set -u
KEY=$1; VAR=$2; NAME=$3
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
export UT_ROOT=$UT_TREES/runs/$NAME UT_PORT=7457 UT_VARIANT=$VAR UT_FAKE_FROM=$KEY UT_TERM=xterm-256color UT_SH=dash
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT"; exit 2; }
mkdir -p "$UT_ROOT"
exec > >(tee "$UT_ROOT/report.txt") 2>&1
SHA=$(git -C "$UT_TREES/wt-$KEY" rev-parse HEAD)
export UT_CB_TEST=$UT_TREES/cbin/$SHA-test UT_CB_VAR=$UT_TREES/cbin/$SHA-$VAR
echo "##### F5 PAGE $NAME base=$SHA variant=$VAR"
cd "$UT_TREES/wt-$KEY" && flock /tmp/ut-7457.lock bash -c 'if ss -ltn 2>/dev/null | grep -q ":7457 "; then echo "PORT 7457 IS BUSY"; exit 4; fi; exec direnv exec . bun "$0" "$1"'  "$HERE/f5page.ts" "$KEY" 2>&1 | grep -a --line-buffered -v '^direnv'
echo "exit ${PIPESTATUS[0]}"
