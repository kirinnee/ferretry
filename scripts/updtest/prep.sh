#!/usr/bin/env bash
# prep.sh <oldSha> <newSha> <baseSha>: trees fin-old / fin-new / fin-base and their compiled builds, once per server (callers hold flock /tmp/ut-fin.lock).
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
for pair in fin-old:$1 fin-new:$2 fin-base:$3; do
  K=${pair%%:*}; SHA=${pair##*:}
  bash scripts/updtest/addtree.sh $K $SHA >/dev/null 2>&1
  CB="$UT_TREES/cbin/$SHA"
  if [ ! -x "$CB/fyd" ]; then
    mkdir -p "$CB/raw"
    (cd "$UT_TREES/wt-$K" && COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile FAILED $K"; exit 3; }
    for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
  fi
done
echo "prep done: $(git -C $UT_TREES/wt-fin-new rev-parse --short HEAD) new, $(git -C $UT_TREES/wt-fin-old rev-parse --short HEAD) old"
