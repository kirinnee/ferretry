#!/usr/bin/env bash
# prep-merge.sh <key> <base-full-sha> <sha> [<sha>...]: a NEW tree wt-<key> at <base>, each <sha> merged in order (merge commits, no edits), bun-installed, and the NORMAL build
# compiled into $UT_TREES/cbin/<merged HEAD>-normal with BUILT-FROM-SHA = that HEAD. Refuses an existing key. Prints "MERGED <key> <HEAD>".
set -eu
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
K=$1; BASE=$2; shift 2
[ -e "$UT_TREES/wt-$K" ] && { echo "REFUSED: wt-$K exists"; exit 5; }
(cd "$HOME/ferretry" && flock 9 && for s in "$BASE" "$@"; do git fetch --quiet origin "$s"; done) 9>"$HOME/ferretry/.fy-git.lock"
bash "$(dirname "$0")/addtree.sh" "$K" "$BASE" >/dev/null 2>&1
W="$UT_TREES/wt-$K"
[ "$(git -C "$W" rev-parse HEAD)" = "$BASE" ] || { echo "REFUSED: wt-$K is not at $BASE"; exit 5; }
for s in "$@"; do git -C "$W" -c user.name=rig -c user.email=rig@example.invalid merge --no-edit -m "rig: merge $s" "$s" >/dev/null || { echo "MERGE CONFLICT with $s"; exit 6; }; done
HEAD=$(git -C "$W" rev-parse HEAD)
(cd "$W" && direnv allow . >/dev/null 2>&1; direnv exec . bun install --frozen-lockfile 2>&1 | tail -1; [ -x ./scripts/local/gen.sh ] && direnv exec . ./scripts/local/gen.sh 2>&1 | tail -1) || true
CB="$UT_TREES/cbin/$HEAD-normal"
mkdir -p "$CB/raw"
(cd "$W" && COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile FAILED: $(tail -3 $CB/compile.log)"; exit 3; }
for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
echo "$HEAD" > "$CB/BUILT-FROM-SHA"
echo "MERGED $K $HEAD $(sha256sum $CB/fyd | cut -c1-16)"
