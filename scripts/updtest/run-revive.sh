#!/usr/bin/env bash
# run-revive.sh <treeKey> <kill|term> <runName>: revive.ts with compiled fy/fyd.
set -u
KEY=$1; HOW=$2; NAME=$3
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest} UT_COMPILED=1 UT_SH=${UT_SH:-dash} UT_TERM=${UT_TERM:-xterm-256color}
export UT_ROOT=$UT_TREES/runs/$NAME UT_FAKE_FROM=$KEY
[ -e "$UT_ROOT" ] && { echo "run folder exists"; exit 2; }
mkdir -p "$UT_ROOT"; exec > >(tee "$UT_ROOT/report.txt") 2>&1
SHA=$(git -C "$UT_TREES/wt-$KEY" rev-parse HEAD); export UT_CBIN="$UT_TREES/cbin/$SHA"
[ -x "$UT_CBIN/fyd" ] || { echo "no compiled build at $UT_CBIN"; exit 3; }
cd "$UT_TREES/wt-$KEY" && direnv exec . bun "$HERE/revive.ts" "$KEY" "$HOW" 2>&1 | grep -av '^direnv' | cut -c1-500
