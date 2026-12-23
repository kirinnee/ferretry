#!/usr/bin/env bash
# run-budget.sh <treeKey> <runName>: budget.pictures.test.ts on the compiled fy and fyd of a tree (see run-claude-proof.sh).
set -u
KEY=$1; NAME=$2
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
export UT_ROOT=$UT_TREES/runs/$NAME UT_FAKE_FROM=$KEY UT_TERM=xterm-256color UT_SH=dash UT_TREE=$KEY
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT"; exit 2; }
mkdir -p "$UT_ROOT"
SHA=$(git -C "$UT_TREES/wt-$KEY" rev-parse HEAD); CB="$UT_TREES/cbin/$SHA"
case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
if [ ! -x "$CB/fyd" ]; then
  mkdir -p "$CB/raw"
  (cd "$UT_TREES/wt-$KEY" && COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile.sh FAILED"; tail -5 "$CB/compile.log"; exit 3; }
  for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
fi
mkdir -p "$UT_ROOT/cbin" && cp "$CB"/fy "$CB"/fyd "$CB"/fyd-browser-worker "$CB"/fyw "$UT_ROOT/cbin/" # own copy: the shared one is swept
export UT_CBIN=$UT_ROOT/cbin
echo "##### BUDGET $NAME tree=$KEY sha=$SHA (compiled)"
cd "$UT_TREES/wt-$KEY" && direnv exec . bun test --timeout 1500000 "$HERE/budget.pictures.test.ts" 2>&1 | grep --line-buffered -av '^direnv' | stdbuf -oL cut -c1-1900 | tee "$UT_ROOT/report.txt"
echo "exit ${PIPESTATUS[0]}"
