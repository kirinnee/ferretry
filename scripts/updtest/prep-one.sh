#!/usr/bin/env bash
# prep-one.sh <key> <fullsha>: the tree wt-<key> and its compiled build, once per server (hold flock /tmp/ut-fin.lock).
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
K=$1; SHA=$2
bash scripts/updtest/addtree.sh $K $SHA >/dev/null 2>&1
HEADNOW=$(git -C "$UT_TREES/wt-$K" rev-parse HEAD 2>/dev/null)
[ "$HEADNOW" = "$SHA" ] || { echo "REFUSED: wt-$K is at ${HEADNOW:-nothing}, not $SHA (a reused key): use a new key"; exit 5; }
CB="$UT_TREES/cbin/$SHA"
if [ ! -x "$CB/fyd" ]; then
  mkdir -p "$CB/raw"
  (cd "$UT_TREES/wt-$K" && COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile FAILED $K"; exit 3; }
  for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
fi
echo "prep-one done: $K $(git -C $UT_TREES/wt-$K rev-parse --short HEAD)"
