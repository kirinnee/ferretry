#!/usr/bin/env bash
# run-u.sh <old cbin> <new cbin> <runName>: the update walk (u.ts). Own port, relay off. Never chmods a shared file.
set -u
OLD=$1; NEW=$2; NAME=$3
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest} UT_TREE_KEY=${UT_TREE_KEY:-f5-base}
export UT_ROOT=$UT_TREES/runs/$NAME UT_PORT=${UT_PORT:-7541} UT_CBIN_OLD=$OLD UT_CBIN_NEW=$NEW UT_CBIN=$OLD UT_TERM=xterm-256color UT_SH=bash UT_FAKE_FROM=$UT_TREE_KEY
export UT_HOME=${UT_HOME:-$UT_ROOT/userhome/.ferretry}
[ -e "$UT_ROOT" ] && { echo "run folder exists"; exit 2; }
trap '"$HERE/reap.sh" "$UT_ROOT" >> "$UT_ROOT/reap.txt" 2>&1' EXIT
mkdir -p "$UT_ROOT"; exec > >(tee "$UT_ROOT/report.txt") 2>&1
for b in "$OLD" "$NEW"; do [ -x "$b/fyd" ] && [ -f "$b/BUILT-FROM-SHA" ] || { echo "no build in $b"; exit 3; }; echo "build $b = $(cat $b/BUILT-FROM-SHA) fyd=$(sha256sum $b/fyd | cut -c1-12)"; done
if ss -ltn 2>/dev/null | grep -q ":$UT_PORT "; then echo "PORT $UT_PORT BUSY"; exit 4; fi
cd "$UT_TREES/wt-$UT_TREE_KEY" && direnv exec . bun "$HERE/${UT_SCRIPT:-u.ts}" 2>&1 | grep -a --line-buffered -v '^direnv'
echo "exit ${PIPESTATUS[0]}"
