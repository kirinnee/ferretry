#!/usr/bin/env bash
# run-rp-cc.sh <cbin folder> <runName> [rows]: the Claude Code half of the reports proof (rp-ten.ts) with the COMPILED build in <cbin folder>, own port, relay off.
# UT_PORT must be unique per lane (7561..7599). Needs the tree wt-f5-base for the harness libs and the Claude Code program at UT_CC_BIN.
set -u
CB=$1; NAME=$2; ROWS=${3:-r10}
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest} UT_TREE_KEY=${UT_TREE_KEY:-f5-base}
export UT_ROOT=$UT_TREES/runs/$NAME UT_PORT=${UT_PORT:-7561} UT_CBIN=$CB UT_ROWS=$ROWS UT_TERM=xterm-256color UT_SH=bash UT_FAKE_FROM=$UT_TREE_KEY
[ -e "$UT_ROOT" ] && { echo "run folder exists"; exit 2; }
mkdir -p "$UT_ROOT"; exec > >(tee "$UT_ROOT/report.txt") 2>&1
[ -x "$CB/fyd" ] || { echo "no build in $CB"; exit 3; }
echo "##### RP-TEN $NAME build=$(cat $CB/BUILT-FROM-SHA 2>/dev/null) fyd=$(sha256sum $CB/fyd | cut -c1-12) port=$UT_PORT"
if ss -ltn 2>/dev/null | grep -q ":$UT_PORT "; then echo "PORT $UT_PORT BUSY"; exit 4; fi
cd "$UT_TREES/wt-$UT_TREE_KEY" && timeout 2400 direnv exec . bun "$HERE/rp-ten.ts" 2>&1 | grep -a --line-buffered -v '^direnv'
rc=${PIPESTATUS[0]}; echo "exit $rc"; bash "$HERE/reap.sh" "$UT_ROOT" 2>&1 | tail -5
