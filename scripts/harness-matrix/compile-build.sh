#!/usr/bin/env bash
# compile-build.sh [kind...] — compile THIS checkout once per kind into ${HM_BUILDS:-$HOME/hm/cbin}/<HEAD sha>-<kind>.
#
# Run it in a fresh checkout of exactly the commit to be tested (on a test server; it is a full compile). Next to the programs it writes
# BUILT-FROM-SHA, the HEAD of the tree they were compiled from: `matrix.ts` refuses a build whose file does not say the sha it was asked for.
# Kinds (as the owner's builds are made): `test` = the preview build (FY_HOSTED_APP_ORIGIN + FY_TRY_INSTANCE, boots only as a preview
# instance); `rc` = a release candidate (FY_RELEASE_TAG=v5.0.0-rc.1); `normal` = the ordinary build. Default: all three. A kind already
# built from this sha is left alone.
set -euo pipefail

sha=$(git rev-parse HEAD)
root=${HM_BUILDS:-$HOME/hm/cbin}
case "$(uname -m)" in
aarch64 | arm64) target=linux-arm64 ;;
*) target=linux-x64-baseline ;;
esac
kinds=("$@")
[ "${#kinds[@]}" -gt 0 ] || kinds=(test rc normal)

for kind in "${kinds[@]}"; do
  out="$root/$sha-$kind"
  if [ -x "$out/fyd" ] && [ "$(cat "$out/BUILT-FROM-SHA" 2>/dev/null || true)" = "$sha" ]; then
    echo "have $kind of $sha"
    continue
  fi
  case "$kind" in
  test) extra=(FY_HOSTED_APP_ORIGIN=https://ferretry-v5.pages.dev FY_TRY_INSTANCE=1) ;;
  rc) extra=(FY_RELEASE_TAG=v5.0.0-rc.1) ;;
  normal) extra=(FY_NONE=1) ;;
  *)
    echo "unknown kind '$kind' (test | rc | normal)" >&2
    exit 2
    ;;
  esac
  rm -rf "$out.part"
  mkdir -p "$out.part/raw"
  started=$(date +%s)
  if ! env "${extra[@]}" COMPILE_TARGETS="$target" COMPILE_OUTDIR="$out.part/raw" bash ./scripts/release/compile.sh >"$out.part/compile.log" 2>&1; then
    echo "COMPILE FAILED ($kind)" >&2
    tail -n 5 "$out.part/compile.log" >&2
    exit 3
  fi
  for name in fy fyd fyd-browser-worker fyw; do
    cp "$out.part/raw/$name-$target" "$out.part/$name"
    chmod 755 "$out.part/$name"
  done
  printf '%s\n' "$sha" >"$out.part/BUILT-FROM-SHA"
  rm -rf "$out"
  mv "$out.part" "$out"
  echo "compiled $kind of $sha in $(($(date +%s) - started)) s into $out ($(hostname))"
done
