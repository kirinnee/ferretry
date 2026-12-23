#!/usr/bin/env bash
# run-crash.sh <treeKey> <runName>: the crash walk (crashwalk.ts) with the COMPILED fyd/fy of the tree; rounds by UT_RA/UT_RB/UT_RC/UT_RD (default 10 each).
set -u
KEY=$1; NAME=${2:-crash-$1-$(date +%m%d-%H%M)}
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
  (cd "$UT_TREES/wt-$KEY" && COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile.sh FAILED (see $CB/compile.log)"; exit 3; }
  for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
fi
export UT_CBIN=$CB
[ -n "${UT_BASE_SHA:-}" ] && export UT_CBIN_BASE="$UT_TREES/cbin/$UT_BASE_SHA"
echo "##### CRASH WALK $NAME tree=$KEY sha=$SHA compiled sh=$UT_SH rounds A=${UT_RA:-10} B=${UT_RB:-10} C=${UT_RC:-10} D=${UT_RD:-10}"
cd "$UT_TREES/wt-$KEY" && direnv exec . bun "$HERE/crashwalk.ts" "$KEY" 2>&1 | grep -av '^direnv' | cut -c1-500
echo "exit ${PIPESTATUS[0]}"
