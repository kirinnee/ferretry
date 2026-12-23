#!/usr/bin/env bash
# run-swap.sh <oldKey> <newKey> <runName>: runtimes made by the OLD build (real Claude Code, made-up server, four presets), the daemon swapped to NEW on the same folder,
# nothing edited: which model does a new start, a resume and a helper ask for? (swap.ts). Both builds are compiled.
set -u
OLD=$1; NEW=$2; NAME=${3:-swap-$1-$2-$(date +%m%d-%H%M)}
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
export UT_ROOT=$UT_TREES/runs/$NAME UT_FAKE_FROM=$NEW UT_TERM=${UT_TERM:-xterm-256color} UT_SH=${UT_SH:-dash}
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT"; exit 2; }
mkdir -p "$UT_ROOT"
exec > >(tee "$UT_ROOT/report.txt") 2>&1
case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
compile() { # <key> -> prints the cbin folder
  local SHA CB; SHA=$(git -C "$UT_TREES/wt-$1" rev-parse HEAD); CB="$UT_TREES/cbin/$SHA"
  if [ ! -x "$CB/fyd" ]; then
    mkdir -p "$CB/raw"
    (cd "$UT_TREES/wt-$1" && COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile.sh FAILED for $1 (see $CB/compile.log)"; exit 3; }
    for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
  fi
  echo "$CB"
}
export UT_CBIN_OLD=$(compile "$OLD") UT_CBIN_NEW=$(compile "$NEW")
echo "##### SWAP $NAME old=$OLD $(git -C $UT_TREES/wt-$OLD rev-parse HEAD) new=$NEW $(git -C $UT_TREES/wt-$NEW rev-parse HEAD) sh=$UT_SH (compiled)"
export UT_OLD=$OLD UT_NEW=$NEW; cd "$UT_TREES/wt-${UT_RUNIN:-$NEW}" && direnv exec . $( [ "${UT_SCRIPT:-swap.ts}" = reload.test.ts ] && echo "bun test --timeout 1500000" || echo bun ) "$HERE/${UT_SCRIPT:-swap.ts}" "$OLD" "$NEW" 2>&1 | grep -av '^direnv' | cut -c1-600
echo "exit ${PIPESTATUS[0]}"
