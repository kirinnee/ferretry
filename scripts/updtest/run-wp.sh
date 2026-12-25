#!/usr/bin/env bash
# run-wp.sh <cbin folder> <run name> <tree key> <port>: Round P rows 4802/4788 with the compiled build, made-up values, relay off.
set -u
CB=$1; NAME=$2; KEY=$3
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest} UT_TREE_KEY=$KEY UT_FAKE_FROM=$KEY
export UT_ROOT=$UT_TREES/runs/$NAME UT_PORT=${4:-7631} UT_CBIN=$CB UT_TERM=xterm-256color UT_SH=bash
[ -e "$UT_ROOT" ] && { echo "run folder exists"; exit 2; }
mkdir -p "$UT_ROOT"; exec > >(tee "$UT_ROOT/report.txt") 2>&1
[ -x "$CB/fyd" ] || { echo "no build in $CB"; exit 3; }
echo "##### WP $NAME build=$(cat $CB/BUILT-FROM-SHA 2>/dev/null) fyd=$(sha256sum $CB/fyd | cut -c1-12) port=$UT_PORT"
cd "$UT_TREES/wt-$KEY" && timeout 2400 direnv exec . bun "$HERE/${UT_WALK:-wp}.ts" 2>&1 | grep -a --line-buffered -v '^direnv'
echo "exit ${PIPESTATUS[0]}"; bash "$HERE/reap.sh" "$UT_ROOT" 2>&1 | tail -5
