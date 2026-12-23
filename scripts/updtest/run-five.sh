#!/usr/bin/env bash
# run-five.sh <treeKey> <codex|claude|strict> <runName>: S17 for the REAL Claude Code program (UT_CC_BIN, default ~/updtest/cc/node_modules/.bin/claude, the public
# package installed in its own folder) at the address of a made-up /v1/messages server, NO login. UT_LOOP starts (default 20) one after the other.
# UT_COMPILED=1 (default) uses the compiled fy and fyd (as run-codex-proof.sh), UT_SH=dash|bash.
set -u
KEY=$1; PROG=$2; NAME=${3:-five-$1-$2-$(date +%m%d-%H%M)}
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
export UT_ROOT=$UT_TREES/runs/$NAME UT_FAKE_FROM=$KEY UT_TERM=${UT_TERM:-xterm-256color} UT_SH=${UT_SH:-dash} UT_COMPILED=${UT_COMPILED:-1}
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT"; exit 2; }
mkdir -p "$UT_ROOT"
exec > >(tee "$UT_ROOT/report.txt") 2>&1
if [ "$UT_COMPILED" = 1 ]; then
  SHA=$(git -C "$UT_TREES/wt-$KEY" rev-parse HEAD)
  case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
  CB="$UT_TREES/cbin/$SHA"
  if [ ! -x "$CB/fyd" ]; then
    mkdir -p "$CB/raw"; T0=$(date +%s)
    (cd "$UT_TREES/wt-$KEY" && COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile.sh FAILED (see $CB/compile.log)"; tail -5 "$CB/compile.log"; exit 3; }
    for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
    echo "compiled fy and fyd in $(( $(date +%s) - T0 )) s into $CB"
  fi
  export UT_CBIN=$CB
fi
echo "##### FIVE MESSAGES $NAME programs=$([ -n "${UT_CBIN:-}" ] && echo COMPILED || echo source) tree=$KEY sha=$(git -C $UT_TREES/wt-$KEY rev-parse HEAD) sh=$UT_SH"
cd "$UT_TREES/wt-$KEY" && direnv exec . bun "$HERE/${UT_SCRIPT:-five.ts}" "$KEY" "$PROG" 2>&1 | grep -av '^direnv' | cut -c1-500
echo "exit ${PIPESTATUS[0]}"
