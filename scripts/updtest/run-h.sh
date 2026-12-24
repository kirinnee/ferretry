#!/usr/bin/env bash
# run-h.sh <cbin folder> <runName> <script.ts>: one of the H walk scripts (scripts/updtest/<script>) with the COMPILED build in <cbin folder>, own port, relay off.
set -u
CB=$1; NAME=$2; SCRIPT=$3
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest} UT_TREE_KEY=${UT_TREE_KEY:-f5-base}
export UT_ROOT=$UT_TREES/runs/$NAME UT_PORT=${UT_PORT:-7541} UT_CBIN=$CB UT_TERM=xterm-256color UT_SH=bash UT_FAKE_FROM=$UT_TREE_KEY
export UT_HOME=${UT_HOME:-$UT_ROOT/userhome/.ferretry}
[ -e "$UT_ROOT" ] && { echo "run folder exists"; exit 2; }
mkdir -p "$UT_ROOT"; exec > >(tee "$UT_ROOT/report.txt") 2>&1
[ -x "$CB/fyd" ] || { echo "no build in $CB"; exit 3; }
echo "##### H $NAME script=$SCRIPT build=$(cat $CB/BUILT-FROM-SHA 2>/dev/null) fyd=$(sha256sum $CB/fyd | cut -c1-12)"
if ss -ltn 2>/dev/null | grep -q ":$UT_PORT "; then echo "PORT $UT_PORT BUSY"; exit 4; fi
cd "$UT_TREES/wt-$UT_TREE_KEY" && timeout 1500 direnv exec . bun "$HERE/$SCRIPT" 2>&1 | grep -a --line-buffered -v '^direnv'
rc=${PIPESTATUS[0]}; echo "exit $rc"; bash "$HERE/reap.sh" "$UT_ROOT" 2>&1 | tail -3
