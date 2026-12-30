#!/usr/bin/env bash
set -euo pipefail

# TINYASR, BUILT BY US: one native library per release target and two WebAssembly programs, from the pinned source.
#   build.sh <outdir>
# The commit id IS the hash of the source. No dependency is fetched (the crate has none), the toolchain is pinned, and nothing of the
# machine goes into a file (fixed folder, paths mapped away), so the same bytes come out each time, on an Intel and on an ARM machine:
# scripts/ci/tinyasr-again.sh builds them at GitHub and compares them with the files beside this script.
# The models are not part of it: Install fetches them from the maker, pinned by size and SHA-256.
SOURCE=https://github.com/dkaraush/tinyasr.git
COMMIT=c2e03f26442ab2e4b9e14c3919a85eede2f86d84
RUST=1.90.0
ZIG=0.14.1
ZIGBUILD=0.20.1
# The oldest glibc the compiled Ferretry itself runs on.
GLIBC=2.17

[ "$#" -eq 1 ] || {
  echo "❌ usage: build.sh <outdir>" >&2
  exit 2
}
mkdir -p "$1"
out="$(cd "$1" && pwd)"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
for tool in cargo cargo-zigbuild git node; do command -v "${tool}" >/dev/null || {
  echo "❌ ${tool} is missing" >&2
  exit 1
}; done
[ "$(cargo --version | awk '{print $2}')" = "${RUST}" ] || {
  echo "❌ cargo is not ${RUST}: $(cargo --version)" >&2
  exit 1
}
[ "$(cargo-zigbuild --version | awk '{print $2}')" = "${ZIGBUILD}" ] || {
  echo "❌ cargo-zigbuild is not ${ZIGBUILD}: $(cargo-zigbuild --version)" >&2
  exit 1
}
[ "$(python3 -m ziglang version 2>/dev/null || zig version)" = "${ZIG}" ] || {
  echo "❌ zig is not ${ZIG}" >&2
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

# The maker's crate builds a static library; this one only turns the same C functions into a shared one.
mkdir -p "${work}/native/src"
cat >"${work}/native/Cargo.toml" <<'TOML'
[package]
name = "tinyasr-native"
version = "0.1.0"
edition = "2024"

[lib]
name = "tinyasr_native"
crate-type = ["cdylib"]

[dependencies]
tinyasr = { path = "../tinyasr", features = ["c-api"] }

[profile.release]
opt-level = 3
lto = "fat"
codegen-units = 1
panic = "abort"
strip = "symbols"

[workspace]
TOML
echo 'pub use tinyasr;' >"${work}/native/src/lib.rs"

remap="--remap-path-prefix=${work}=/tinyasr --remap-path-prefix=${CARGO_HOME:-${HOME}/.cargo}=/cargo --remap-path-prefix=$(rustc --print sysroot)=/rust"
export CARGO_INCREMENTAL=0 SOURCE_DATE_EPOCH=0
native() { # <rust target> <zigbuild target> <built name> <file> [more flags]
  (cd "${work}/native" && RUSTFLAGS="${remap} ${5:-}" cargo zigbuild --release --offline --target "$2")
  mkdir -p "${out}/$(dirname "$4")"
  cp "${work}/native/target/$1/release/$3" "${out}/$4"
}
native x86_64-unknown-linux-gnu "x86_64-unknown-linux-gnu.${GLIBC}" libtinyasr_native.so linux-x64/libtinyasr.so
native aarch64-unknown-linux-gnu "aarch64-unknown-linux-gnu.${GLIBC}" libtinyasr_native.so linux-arm64/libtinyasr.so
native aarch64-apple-darwin aarch64-apple-darwin libtinyasr_native.dylib darwin-arm64/libtinyasr.dylib "-C link-arg=-Wl,-install_name,@rpath/libtinyasr.dylib"
# The one thing the linker makes up anew each time.
node "${here}/mac-id.mjs" "${out}/darwin-arm64/libtinyasr.dylib"

web() { # <features> <file>
  (cd "${work}/tinyasr/web/wasm" && RUSTFLAGS="${remap} -C target-feature=$1 -C strip=symbols" cargo build --release --offline --target wasm32-unknown-unknown --target-dir "target/$2")
  mkdir -p "${out}/web"
  cp "${work}/tinyasr/web/wasm/target/$2/wasm32-unknown-unknown/release/tinyasr_web.wasm" "${out}/web/$2.wasm"
}
web +simd128 tinyasr
web +simd128,+relaxed-simd tinyasr-relaxed
cp "${work}/tinyasr/LICENSE" "${out}/LICENSE"

chmod 644 "${out}"/*/* "${out}/LICENSE"
(cd "${out}" && find . -type f \( -name '*.so' -o -name '*.dylib' -o -name '*.wasm' \) | sort | xargs sha256sum)
