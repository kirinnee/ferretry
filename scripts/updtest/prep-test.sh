#!/usr/bin/env bash
# prep-test.sh <key> <fullsha>: the tree wt-<key> and ONE compiled build of it, the TEST kind (the owner's 5.0 kind: fixed port 7457, FY_PREVIEW_INSTANCE=1): cbin/<sha>-test. Hold flock /tmp/ut-fin.lock.
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
K=$1; SHA=$2
bash scripts/updtest/addtree.sh $K $SHA >/dev/null 2>&1
HEADNOW=$(git -C "$UT_TREES/wt-$K" rev-parse HEAD 2>/dev/null)
[ "$HEADNOW" = "$SHA" ] || { echo "REFUSED: wt-$K is at ${HEADNOW:-nothing}, not $SHA: use a new key"; exit 5; }
CB="$UT_TREES/cbin/$SHA-test"
if [ ! -x "$CB/fyd" ]; then
  mkdir -p "$CB/raw"
  (cd "$UT_TREES/wt-$K" && env FY_HOSTED_APP_ORIGIN=https://ferretry-v5.pages.dev FY_TRY_INSTANCE=1 COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile FAILED: $(tail -3 $CB/compile.log | tr '\n' ' ')"; exit 3; }
  for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
fi
echo "$SHA" > "$CB/BUILT-FROM-SHA"
echo "built test kind: $CB $(sha256sum $CB/fyd | cut -c1-12)"
