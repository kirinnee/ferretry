#!/usr/bin/env bash
# run-f5.sh <treeKey> <rc|normal> <runName>: the fy5 -> fy rehearsal (f5port.ts). Needs cbin/<sha>-test and cbin/<sha>-<variant> (prep-var.sh). Holds /tmp/ut-7457.lock for the whole run (the preview build boots only on port 7457).
set -u
KEY=$1; VAR=$2; NAME=$3
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
export UT_ROOT=$UT_TREES/runs/$NAME UT_PORT=${UT_PORT_OVERRIDE:-7611} UT_VARIANT=$VAR UT_FAKE_FROM=$KEY UT_TERM=${UT_TERM:-xterm-256color} UT_SH=${UT_SH:-dash}
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT"; exit 2; }
mkdir -p "$UT_ROOT"
exec > >(tee "$UT_ROOT/report.txt") 2>&1
SHA=$(git -C "$UT_TREES/wt-$KEY" rev-parse HEAD)
CBB=${UT_CB_BASE:-$UT_TREES/cbin}
export UT_CB_TEST=$CBB/$SHA-test UT_CB_VAR=$CBB/$SHA-$VAR
for d in "$UT_CB_TEST" "$UT_CB_VAR"; do [ -x "$d/fyd" ] || { echo "no compiled build in $d"; exit 3; }; if [ -f "$d/BUILT-FROM-SHA" ] && [ "$(cat "$d/BUILT-FROM-SHA")" != "$SHA" ]; then echo "REFUSED: $d was built from $(cat "$d/BUILT-FROM-SHA"), not $SHA"; exit 5; fi; done
echo "##### F5 PORT $NAME base=$SHA variant=$VAR claude=$(${UT_CC_BIN:-/home/kirin/updtest/cc/node_modules/.bin/claude} --version 2>&1 | head -1)"
cd "$UT_TREES/wt-$KEY" && flock /tmp/ut-7457.lock direnv exec . bun "$HERE/f5port.ts" "$KEY" 2>&1 | grep -a --line-buffered -v "^direnv"
echo "exit ${PIPESTATUS[0]}"
