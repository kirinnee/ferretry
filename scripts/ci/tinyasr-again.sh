#!/usr/bin/env bash
set -euo pipefail

# THE TINYASR FILES IN THIS REPOSITORY ARE WHAT THEIR SOURCE GIVES: builds them again (packages/plugins/voice/native/tinyasr/build.sh, from the
# pinned commit with the pinned compilers) and wants the same bytes, file by file. A built file nobody can check is a stranger's binary.
#   tinyasr-again.sh [--always]
# It builds when the files, their script, this script or its caller are not those of the base; when it cannot tell, it builds.
#   TINYASR_BASE_SHA   the commit to compare with (a pull request's base); empty: build
#
# It needs the network (rustup, PyPI, github.com) and about three minutes. It runs outside the devshell: the compilers are pinned here.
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
rustup toolchain install 1.90.0 --profile minimal -t x86_64-unknown-linux-gnu -t aarch64-unknown-linux-gnu -t aarch64-apple-darwin -t wasm32-unknown-unknown
export RUSTUP_TOOLCHAIN=1.90.0
python3 -m venv "${tools}/venv"
# Each wheel by its SHA-256, the Intel and the ARM one: the compiler is as pinned as the source.
cat >"${tools}/wheels.txt" <<'WHEELS'
ziglang==0.14.1 --hash=sha256:6eb9d4d759b292c83810dbee2e9e8e3fbfbf01d864e6e9811bae711fd74e1c2f --hash=sha256:7994b27f3cbfcedea43f9b7552e38b45857bdf0e9a45065474092dd74e7048cf
cargo-zigbuild==0.20.1 --hash=sha256:cb9508149ee63d60e5110ff24b527ab25ed418a6329252aa4f86868197c55bf6 --hash=sha256:00f3cec957d5d02a13164f7cb7c6079a3ef4bf7666899dcf723336f1d31513fc
WHEELS
"${tools}/venv/bin/pip" install --quiet --require-hashes --only-binary :all: --no-deps -r "${tools}/wheels.txt"
PATH="${tools}/venv/bin:${PATH}" "${files}/build.sh" "${tools}/out"

other=0
for built in linux-x64/libtinyasr.so linux-arm64/libtinyasr.so darwin-arm64/libtinyasr.dylib web/tinyasr.wasm web/tinyasr-relaxed.wasm LICENSE; do
  if cmp -s "${tools}/out/${built}" "${files}/${built}"; then echo "✅ ${built}"; else
    echo "❌ ${files}/${built} is not what the source gives: $(sha256sum "${tools}/out/${built}" | cut -d' ' -f1) was built" >&2
    other=1
  fi
done
exit "${other}"
