#!/usr/bin/env bash
set -euo pipefail

# TINYASR FOR THE BROWSER, BUILT BY US: one WebAssembly program from the pinned source.
#   build.sh <outdir>
# The commit id IS the hash of the source. No dependency is fetched (the crate has none), the toolchain is pinned, and nothing of the
# machine goes into the file (fixed folder, paths mapped away), so the same bytes come out each time, on an Intel and on an ARM machine:
# scripts/ci/tinyasr-again.sh builds them at GitHub and compares them with the files beside this script.
# The models are not part of it: Install fetches them from the maker, pinned by size and SHA-256.
SOURCE=https://github.com/dkaraush/tinyasr.git
COMMIT=c2e03f26442ab2e4b9e14c3919a85eede2f86d84
RUST=1.90.0

[ "$#" -eq 1 ] || {
  echo "❌ usage: build.sh <outdir>" >&2
  exit 2
}
mkdir -p "$1"
out="$(cd "$1" && pwd)"
for tool in cargo git; do command -v "${tool}" >/dev/null || {
  echo "❌ ${tool} is missing" >&2
  exit 1
}; done
[ "$(cargo --version | awk '{print $2}')" = "${RUST}" ] || {
  echo "❌ cargo is not ${RUST}: $(cargo --version)" >&2
  exit 1
}

# ALWAYS THE SAME FOLDER: the compiler mixes a package's path into the names inside the files, so another folder gives other bytes.
work=/tmp/ferretry-tinyasr-build
mkdir "${work}" || {
  echo "❌ ${work} is already there: another build runs, or one was cut off (look, then delete it)" >&2
  exit 1
}
trap 'rm -rf -- /tmp/ferretry-tinyasr-build' EXIT
git init -q "${work}/tinyasr"
git -C "${work}/tinyasr" remote add origin "${SOURCE}"
git -C "${work}/tinyasr" fetch -q --depth 1 --filter=blob:none origin "${COMMIT}"
git -C "${work}/tinyasr" sparse-checkout set --no-cone '/Cargo.toml' '/LICENSE' '/src/' '/include/' '/web/wasm/'
git -C "${work}/tinyasr" checkout -q "${COMMIT}"
[ "$(git -C "${work}/tinyasr" rev-parse HEAD)" = "${COMMIT}" ] || {
  echo "❌ the source is not ${COMMIT}" >&2
  exit 1
}

remap="--remap-path-prefix=${work}=/tinyasr --remap-path-prefix=${CARGO_HOME:-${HOME}/.cargo}=/cargo --remap-path-prefix=$(rustc --print sysroot)=/rust"
export CARGO_INCREMENTAL=0 SOURCE_DATE_EPOCH=0
(cd "${work}/tinyasr/web/wasm" && RUSTFLAGS="${remap} -C target-feature=+simd128 -C strip=symbols" cargo build --release --offline --target wasm32-unknown-unknown --target-dir target/tinyasr)
mkdir -p "${out}/web"
cp "${work}/tinyasr/web/wasm/target/tinyasr/wasm32-unknown-unknown/release/tinyasr_web.wasm" "${out}/web/tinyasr.wasm"
cp "${work}/tinyasr/LICENSE" "${out}/LICENSE"

chmod 644 "${out}/web/tinyasr.wasm" "${out}/LICENSE"
(cd "${out}" && sha256sum web/tinyasr.wasm)
