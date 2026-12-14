#!/bin/sh
# A STATEFUL stand-in for `gh`, for preview.test.ts. State lives in $GH_STATE (a directory): `release` and `tag` are marker
# files, `assets/` holds each uploaded file. It models what GitHub does that the first stub got wrong: `release create`
# creates the tag too (and `--verify-tag` fails when there is none), and a POST of a ref that exists is a 422. Switches:
#   FAIL_READ=1      every read of the release answers 503, not 404
#   BRANCH_STATUS    compare <sha>...rebuild/5.0-after (default ahead)
#   PUB_STATUS       compare <published>...<sha> (default ahead)
#   PRERELEASE, LATEST   what the proof reads back
echo "$*" >>"$GH_STATE/calls.log"
assets="$GH_STATE/assets"
mkdir -p "$assets"

read_release() {
  if [ "${FAIL_READ:-}" = 1 ]; then
    echo "gh: Service Unavailable (HTTP 503)" >&2
    exit 1
  fi
  if [ ! -f "$GH_STATE/release" ]; then
    echo "gh: Not Found (HTTP 404)" >&2
    exit 1
  fi
}

case "$*" in
"api repos/o/r/compare/"*"...rebuild/5.0-after --jq .status")
  echo "${BRANCH_STATUS:-ahead}"
  ;;
"api repos/o/r/compare/"*" --jq .status")
  echo "${PUB_STATUS:-ahead}"
  ;;
"api repos/o/r/releases/tags/v5-preview --jq .assets[].name")
  read_release
  ls "$assets"
  ;;
"api repos/o/r/releases/tags/v5-preview --jq .id")
  read_release
  echo 1
  ;;
"api repos/o/r/git/ref/tags/v5-preview --jq .ref")
  if [ -f "$GH_STATE/tag" ]; then echo refs/tags/v5-preview; else
    echo "gh: Not Found (HTTP 404)" >&2
    exit 1
  fi
  ;;
"api repos/o/r --jq .default_branch")
  echo main
  ;;
"api -X POST repos/o/r/git/refs "*)
  if [ -f "$GH_STATE/tag" ]; then
    echo "gh: Reference already exists (HTTP 422)" >&2
    exit 1
  fi
  : >"$GH_STATE/tag"
  ;;
"api -X PATCH repos/o/r/git/refs/"*)
  :
  ;;
"api repos/o/r/releases/latest --jq .tag_name")
  echo "${LATEST:-v4.297.0}"
  ;;
"release create v5-preview "*)
  if [ -f "$GH_STATE/release" ]; then
    echo "gh: a release with that tag already exists" >&2
    exit 1
  fi
  case "$*" in
  *--verify-tag*)
    if [ ! -f "$GH_STATE/tag" ]; then
      echo "gh: tag v5-preview does not exist" >&2
      exit 1
    fi
    ;;
  *) : >"$GH_STATE/tag" ;;
  esac
  : >"$GH_STATE/release"
  ;;
"release upload v5-preview "*)
  [ -f "$GH_STATE/release" ] || exit 1
  cp "$4" "$assets/$(basename "$4")"
  ;;
"release download v5-preview --repo o/r --pattern preview.txt --output -")
  read_release
  cat "$assets/preview.txt"
  ;;
"release view v5-preview --repo o/r --json assets --jq .assets[].name")
  ls "$assets"
  ;;
"release view v5-preview --repo o/r --json isPrerelease --jq .isPrerelease")
  echo "${PRERELEASE:-true}"
  ;;
"release delete-asset v5-preview "*)
  rm -f "$assets/$4"
  ;;
"release edit v5-preview "*)
  :
  ;;
esac
exit 0
