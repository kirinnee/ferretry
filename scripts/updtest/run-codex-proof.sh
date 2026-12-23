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
echo "##### CODEX PROOF $NAME tree=$KEY sha=$(git -C $UT_TREES/wt-$KEY rev-parse HEAD)"
cd "$UT_TREES/wt-$KEY" && direnv exec . bun "$HERE/cx.ts" "$KEY" 2>&1 | grep -av '^direnv' | cut -c1-400
echo "exit ${PIPESTATUS[0]}"
[ -f "$UT_ROOT/shim.log" ] && { echo "##### shim.log"; head -60 "$UT_ROOT/shim.log"; }
