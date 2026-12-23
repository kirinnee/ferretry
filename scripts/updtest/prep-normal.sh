#!/usr/bin/env bash
# prep-normal.sh <key> <fullsha>: the tree wt-<key> at EXACTLY <fullsha> (refuses otherwise) and ONE compiled build, the ordinary release kind: cbin/<sha>-normal with BUILT-FROM-SHA. Run it through remote.sh on a server.
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
K=$1; SHA=$2
bash scripts/updtest/addtree.sh $K $SHA >/dev/null 2>&1
HEADNOW=$(git -C "$UT_TREES/wt-$K" rev-parse HEAD 2>/dev/null)
[ "$HEADNOW" = "$SHA" ] || { echo "REFUSED: wt-$K is at ${HEADNOW:-nothing}, not $SHA: use a new key"; exit 5; }
CB="$UT_TREES/cbin/$SHA-normal"
if [ ! -x "$CB/fyd" ]; then
  mkdir -p "$CB/raw"
  (cd "$UT_TREES/wt-$K" && env FY_NONE=1 COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile FAILED: $(tail -3 $CB/compile.log)"; exit 3; }
  for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
fi
echo "$SHA" > "$CB/BUILT-FROM-SHA"
echo "built normal: $CB fyd=$(sha256sum $CB/fyd | cut -c1-12) tree HEAD=$(git -C $UT_TREES/wt-$K rev-parse HEAD)"
