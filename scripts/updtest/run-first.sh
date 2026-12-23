#!/usr/bin/env bash
# run-first.sh <treeKey> <runName>: first4494.ts on the compiled build of a tree (UT_CC_BIN = the Claude Code program; default 2.1.353).
set -u
KEY=$1; NAME=$2
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
export UT_ROOT=$UT_TREES/runs/$NAME UT_FAKE_FROM=$KEY UT_TERM=${UT_TERM:-xterm-256color} UT_SH=${UT_SH:-dash}
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT"; exit 2; }
mkdir -p "$UT_ROOT"
exec > >(tee "$UT_ROOT/report.txt") 2>&1
case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
SHA=$(git -C "$UT_TREES/wt-$KEY" rev-parse HEAD); CB="$UT_TREES/cbin/$SHA"
if [ ! -x "$CB/fyd" ]; then
  mkdir -p "$CB/raw"
  (cd "$UT_TREES/wt-$KEY" && COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile.sh FAILED"; exit 3; }
  for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
fi
export UT_CBIN_NEW=$CB
cd "$UT_TREES/wt-$KEY" && direnv exec . bun "$HERE/first4494.ts" v5 "$KEY" 2>&1 | grep -a -v "^direnv"
echo "exit ${PIPESTATUS[0]}"
