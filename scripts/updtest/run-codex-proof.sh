#!/usr/bin/env bash
# run-codex-proof.sh <treeKey> [runName]: S17 — the real pinned Codex + a made-up model server through the daemon of <treeKey> (worktree $UT_TREES/wt-<key>).
# Everything lives in $UT_TREES/runs/<runName>/ ; never deletes ; prints the table and writes report.txt there.
set -u
KEY=$1; NAME=${2:-cx-$1-$(date +%m%d-%H%M)}
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
export UT_ROOT=$UT_TREES/runs/$NAME UT_FAKE_FROM=$KEY UT_TERM=${UT_TERM:-xterm-256color}
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT"; exit 2; }
mkdir -p "$UT_ROOT"
exec > >(tee "$UT_ROOT/report.txt") 2>&1
if [ "${UT_COMPILED:-0}" = 1 ]; then
  # the COMPILED fy and fyd (scripts/release/compile.sh, this host's target only), cached per sha, as the owner's build is made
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
echo "##### CODEX PROOF $NAME programs=$([ -n "${UT_CBIN:-}" ] && echo COMPILED || echo source) tree=$KEY sha=$(git -C $UT_TREES/wt-$KEY rev-parse HEAD)"
cd "$UT_TREES/wt-$KEY" && direnv exec . bun "$HERE/cx.ts" "$KEY" 2>&1 | grep -av '^direnv' | cut -c1-400
echo "exit ${PIPESTATUS[0]}"
[ -f "$UT_ROOT/shim.log" ] && { echo "##### shim.log"; head -60 "$UT_ROOT/shim.log"; }
