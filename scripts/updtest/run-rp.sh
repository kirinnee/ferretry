#!/usr/bin/env bash
# run-rp.sh <cbin folder> <runName> [rows]: the reports proof (rp.ts) with the COMPILED build in <cbin folder>, own port, relay off. Needs the tree wt-f5-base for the harness libs.
set -u
CB=$1; NAME=$2; ROWS=${3:-r1}
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest} UT_TREE_KEY=${UT_TREE_KEY:-f5-base}
export UT_ROOT=$UT_TREES/runs/$NAME UT_PORT=${UT_PORT:-7541} UT_CBIN=$CB UT_ROWS=$ROWS UT_TERM=xterm-256color UT_SH=bash UT_FAKE_FROM=$UT_TREE_KEY
export UT_HOME=${UT_HOME:-$UT_ROOT/userhome/.ferretry}
[ -e "$UT_ROOT" ] && { echo "run folder exists"; exit 2; }
trap '"$HERE/reap.sh" "$UT_ROOT" >> "$UT_ROOT/reap.txt" 2>&1' EXIT
mkdir -p "$UT_ROOT"; exec > >(tee "$UT_ROOT/report.txt") 2>&1
[ -x "$CB/fyd" ] || { echo "no build in $CB"; exit 3; }
echo "##### RP $NAME build=$(cat $CB/BUILT-FROM-SHA 2>/dev/null) fyd=$(sha256sum $CB/fyd | cut -c1-12)"
if ss -ltn 2>/dev/null | grep -q ":$UT_PORT "; then echo "PORT $UT_PORT BUSY"; exit 4; fi
cd "$UT_TREES/wt-$UT_TREE_KEY" && direnv exec . bun "$HERE/rp.ts" 2>&1 | grep -a --line-buffered -v '^direnv'
echo "exit ${PIPESTATUS[0]}"
