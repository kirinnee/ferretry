#!/usr/bin/env bash
# run-v4.sh <v4|v5> <treeKey> <runName> [v4-release-bin-folder]: v4.ts in its own run folder. v4 = a release's own binaries (folder with fy, fyd);
# v5 = a compiled tree build (the tree key's HEAD). UT_CC_BIN names the Claude Code program (default 2.1.353).
set -u
MODE=$1; KEY=$2; NAME=$3; BINDIR=${4:-}
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
export UT_ROOT=$UT_TREES/runs/$NAME UT_FAKE_FROM=$KEY UT_TERM=${UT_TERM:-xterm-256color} UT_SH=${UT_SH:-dash}
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT"; exit 2; }
mkdir -p "$UT_ROOT"
exec > >(tee "$UT_ROOT/report.txt") 2>&1
case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
if [ "$MODE" = v4 ]; then
  export UT_CBIN=$BINDIR
else
  SHA=$(git -C "$UT_TREES/wt-$KEY" rev-parse HEAD); CB="$UT_TREES/cbin/$SHA"
  if [ ! -x "$CB/fyd" ]; then
    mkdir -p "$CB/raw"
    (cd "$UT_TREES/wt-$KEY" && COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile.sh FAILED"; exit 3; }
    for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
  fi
  export UT_CBIN_NEW=$CB
fi
echo "##### V4/V5 ROW RUN $NAME mode=$MODE tree=$KEY bin=${UT_CBIN:-$UT_CBIN_NEW} claude=$(${UT_CC_BIN:-/home/kirin/updtest/cc/node_modules/.bin/claude} --version 2>&1 | head -1)"
cd "$UT_TREES/wt-$KEY" && direnv exec . bun "$HERE/v4.ts" "$MODE" "$KEY" 2>&1 | grep -a -v "^direnv"
echo "exit ${PIPESTATUS[0]}"
