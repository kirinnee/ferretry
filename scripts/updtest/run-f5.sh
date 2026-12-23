#!/usr/bin/env bash
# run-f5.sh <treeKey> <rc|normal> <runName>: the fy5 -> fy rehearsal (f5.ts). Needs cbin/<sha>-test and cbin/<sha>-<variant> (prep-var.sh). Holds /tmp/ut-7457.lock for the whole run (the preview build boots only on port 7457).
set -u
KEY=$1; VAR=$2; NAME=$3
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
export UT_ROOT=$UT_TREES/runs/$NAME UT_PORT=7457 UT_VARIANT=$VAR UT_FAKE_FROM=$KEY UT_TERM=${UT_TERM:-xterm-256color} UT_SH=${UT_SH:-dash}
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT"; exit 2; }
mkdir -p "$UT_ROOT"
exec > >(tee "$UT_ROOT/report.txt") 2>&1
SHA=$(git -C "$UT_TREES/wt-$KEY" rev-parse HEAD)
export UT_CB_TEST=$UT_TREES/cbin/$SHA-test UT_CB_VAR=$UT_TREES/cbin/$SHA-$VAR
for d in "$UT_CB_TEST" "$UT_CB_VAR"; do [ -x "$d/fyd" ] || { echo "no compiled build in $d"; exit 3; }; done
if ss -ltn 2>/dev/null | grep -q ':7457 '; then echo "PORT 7457 IS BUSY on this server (someone else's daemon); not touching it"; ss -ltnp 2>/dev/null | grep ':7457 ' | cut -c1-160; exit 4; fi
echo "##### F5 REHEARSAL $NAME base=$SHA variant=$VAR claude=$(${UT_CC_BIN:-/home/kirin/updtest/cc/node_modules/.bin/claude} --version 2>&1 | head -1)"
cd "$UT_TREES/wt-$KEY" && flock /tmp/ut-7457.lock direnv exec . bun "$HERE/f5.ts" "$KEY" 2>&1 | grep -a --line-buffered -v '^direnv' | sed -u 's/^\(.\{900\}\).*/\1/'
echo "exit ${PIPESTATUS[0]}"
