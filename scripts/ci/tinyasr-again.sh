#!/usr/bin/env bash
set -euo pipefail

# THE TINYASR FILES IN THIS REPOSITORY ARE WHAT THEIR SOURCE GIVES: builds them again (packages/plugins/voice/native/tinyasr/build.sh, from the
# pinned commit with the pinned compiler) and wants the same bytes, file by file. A built file nobody can check is a stranger's binary.
#   tinyasr-again.sh [--always]
# It builds when the files, their script, this script or its caller are not those of the base; when it cannot tell, it builds.
#   TINYASR_BASE_SHA   the commit to compare with (a pull request's base); empty: build
#
# It needs the network (rustup, github.com). It runs outside the devshell: the compiler is pinned here.
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "${root}"
files=packages/plugins/voice/native/tinyasr
watched=("${files}" scripts/ci/tinyasr-again.sh .github/workflows/ci.yaml)

base="${TINYASR_BASE_SHA:-}"
if [[ ${1:-} != --always && ${base} =~ ^[0-9a-f]{40,64}$ ]] && git fetch --quiet --no-tags --depth 1 origin "${base}"; then
  same=1
  for path in "${watched[@]}"; do
    [[ "$(git rev-parse --quiet --verify "HEAD:${path}" || echo here)" == "$(git rev-parse --quiet --verify "${base}:${path}" || echo there)" ]] || same=0
  done
  if [[ ${same} == 1 ]]; then
    echo "✅ TinyASR's files and their build are those of the base: not built again"
    exit 0
  fi
fi

tools="$(mktemp -d)"
trap 'rm -rf -- "${tools}"' EXIT
rustup toolchain install 1.90.0 --profile minimal -t wasm32-unknown-unknown
export RUSTUP_TOOLCHAIN=1.90.0
"${files}/build.sh" "${tools}/out"

other=0
for built in web/tinyasr.wasm LICENSE; do
  if cmp -s "${tools}/out/${built}" "${files}/${built}"; then echo "✅ ${built}"; else
    echo "❌ ${files}/${built} is not what the source gives: $(sha256sum "${tools}/out/${built}" | cut -d' ' -f1) was built" >&2
    other=1
  fi
done
exit "${other}"
