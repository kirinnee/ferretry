#!/usr/bin/env bash
# prep-var.sh <key> <fullsha>: the tree wt-<key> and THREE compiled builds of it (hold flock /tmp/ut-fin.lock), for the fy5 -> fy rehearsal:
#   cbin/<sha>-test    the owner's 5.0 PREVIEW build: origin https://ferretry-v5.pages.dev + FY_TRY_INSTANCE=1 (no passkey; boots only on port 7457 with FY_PREVIEW_INSTANCE=1)
#   cbin/<sha>-rc      a release-candidate build (FY_RELEASE_TAG=v5.0.0-rc.1): the SAME origin as the preview, a REAL build (passkey on)
#   cbin/<sha>-normal  the ordinary release build: the production origin, passkey on
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
case "$(uname -m)" in aarch64|arm64) TGT=linux-arm64 ;; *) TGT=linux-x64-baseline ;; esac
K=$1; SHA=$2
bash scripts/updtest/addtree.sh $K $SHA >/dev/null 2>&1
HEADNOW=$(git -C "$UT_TREES/wt-$K" rev-parse HEAD 2>/dev/null)
[ "$HEADNOW" = "$SHA" ] || { echo "REFUSED: wt-$K is at ${HEADNOW:-nothing}, not $SHA (a reused key): use a new key"; exit 5; }
build() { # <variant> <env...>
  local V=$1; shift
  local CB="$UT_TREES/cbin/$SHA-$V"
  if [ ! -x "$CB/fyd" ]; then
    mkdir -p "$CB/raw"
    (cd "$UT_TREES/wt-$K" && env "$@" COMPILE_TARGETS=$TGT COMPILE_OUTDIR="$CB/raw" direnv exec . bash ./scripts/release/compile.sh) > "$CB/compile.log" 2>&1 || { echo "compile FAILED $V: $(tail -3 $CB/compile.log)"; return 3; }
    for n in fy fyd fyd-browser-worker fyw; do [ -f "$CB/raw/$n-$TGT" ] && cp "$CB/raw/$n-$TGT" "$CB/$n" && chmod 755 "$CB/$n"; done
  fi
  echo "built $V: $(ls $CB | tr '\n' ' ')"
}
build test FY_HOSTED_APP_ORIGIN=https://ferretry-v5.pages.dev FY_TRY_INSTANCE=1 || exit 3
build rc FY_RELEASE_TAG=v5.0.0-rc.1 || exit 3
build normal FY_NONE=1 || exit 3
echo "prep-var done: $K $(git -C $UT_TREES/wt-$K rev-parse --short HEAD)"
