#!/usr/bin/env bash
# THROWAWAY (never merged, never pushed as a product branch): two patched builds of this tree, stamped 5.0.0 and 5.0.1, packed and signed
# as the release does, for one real update run on a test server. Feed address and key are swapped in this checkout only.
set -euo pipefail
R=/home/kirin/ug-real
PORT=18461
mkdir -p "$R"
cd "$(git rev-parse --show-toplevel)"
echo "server: $(hostname) head: $(git rev-parse HEAD)"
git status --short | head -5

[ -f "$R/key.pem" ] || { (umask 077 && openssl genpkey -algorithm ed25519 -out "$R/key.pem"); }
pub="$(openssl pkey -in "$R/key.pem" -pubout -outform DER | openssl base64 -A | tr '+/' '-_' | tr -d '=')"
echo "throwaway public key: $pub"

# ---- the patch: the four release addresses (one file) and the trusted key list (one file)
rel=packages/plugins/updates/contract/release.ts
sed -i -e 's#https://api.github.com/repos/#http://127.0.0.1:'"$PORT"'/api/repos/#' \
  -e 's#https://github.com/${RELEASE_SLUG}/releases/download/#http://127.0.0.1:'"$PORT"'/dl/#' "$rel"
sed -i -e "s#^export const DAEMON_RELEASE_KEYS: readonly string\[\] = \[\];#export const DAEMON_RELEASE_KEYS: readonly string[] = ['$pub'];#" packages/plugins/updates/contract/keys.ts
# the daemon may only call the hosts its manifest names: the loopback feed host is added to that list (nothing else changes)
sed -i -e "s#network: \['api.github.com', 'github.com', 'objects.githubusercontent.com'\]#network: ['api.github.com', 'github.com', 'objects.githubusercontent.com', '127.0.0.1']#" packages/plugins/updates/manifest.ts
grep -q "'127.0.0.1'\]" packages/plugins/updates/manifest.ts
# the app's Update button launches `fy update --run` with no --yes and stdin ignored, so the client refuses off a terminal (a base fault, reported, NOT cured here): the throwaway build adds --yes to that one launch line
sed -i -e "s#Object.freeze(\['update', '--run'\])#Object.freeze(['update', '--run', '--yes'])#" packages/core/kernel/host/adapters/update-host.ts
grep -q "'--run', '--yes'" packages/core/kernel/host/adapters/update-host.ts
git diff -- packages > "$R/throwaway-feed-key.patch"
echo "---- patch (feed address + key) ----"; cat "$R/throwaway-feed-key.patch"
git diff --stat -- . ':!packages/plugins/updates/contract/release.ts' ':!packages/plugins/updates/contract/keys.ts' | tail -3
grep -q "http://127.0.0.1:$PORT/api" "$rel" && grep -q "http://127.0.0.1:$PORT/dl" "$rel"
grep -q "'$pub'" packages/plugins/updates/contract/keys.ts

defines=()
while IFS= read -r d; do [ -n "$d" ] && defines+=(--define "$d"); done < <(./scripts/ci/hosted-app-origin.sh --defines)
bins="$(./scripts/release/compile.sh --list | awk -F'\t' '$3=="fy" || $3=="fyd"')"
echo "$bins"

build() { # <version> <outdir>
  local v="$1" out="$2" pkg entry name
  mkdir -p "$out"
  while IFS=$'\t' read -r pkg entry name; do
    echo "🔨 $name $v"
    bun ./scripts/release/compile-executable.ts --entry "./$pkg/$entry" --target bun-linux-x64-baseline --outfile "$out/$name" "${defines[@]}"
  done <<<"$bins"
}
pack() { # <outdir> <distdir> (fy + fyd from outdir)
  local out="$1" dist="$2" tmp
  rm -rf "$dist"; mkdir -p "$dist"; tmp="$(mktemp -d)"
  cp "$out/fy" "$out/fyd" "$tmp/"
  tar -czf "$dist/fy_linux_amd64.tar.gz" -C "$tmp" fy fyd
  (cd "$dist" && sha256sum fy_linux_amd64.tar.gz > checksums.txt)
  ./scripts/ci/sign-daemon-release.sh "$dist" < "$R/key.pem"
  rm -rf "$tmp"
}

rm -rf "$R"/b5.0.0 "$R"/b5.0.1
build 5.0.0 "$R/b5.0.0"
for f in packages/cli/package.json packages/core/kernel/package.json; do sed -i 's/"version": "5.0.0"/"version": "5.0.1"/' "$f"; done
git diff -- packages/cli/package.json packages/core/kernel/package.json > "$R/throwaway-stamp-5.0.1.patch"
cat "$R/throwaway-stamp-5.0.1.patch"
build 5.0.1 "$R/b5.0.1"
for f in packages/cli/package.json packages/core/kernel/package.json; do sed -i 's/"version": "5.0.1"/"version": "5.0.0"/' "$f"; done

pack "$R/b5.0.0" "$R/dist-5.0.0"
pack "$R/b5.0.1" "$R/dist-5.0.1-good"
# the broken 5.0.1: its fyd answers the update's own probe (the probe sets FY_UPDATE_CHECK=off) and ends at once on every other start
mkdir -p "$R/b5.0.1-broken"
cp "$R/b5.0.1/fy" "$R/b5.0.1-broken/fy"
cat > "$R/b5.0.1-broken/fyd" <<'WRAP'
#!/bin/sh
if [ "${FY_UPDATE_CHECK:-}" = off ]; then exec /home/kirin/ug-real/b5.0.1/fyd "$@"; fi
exit 1
WRAP
chmod 755 "$R/b5.0.1-broken/fyd"
pack "$R/b5.0.1-broken" "$R/dist-5.0.1-broken"
ls -la "$R" "$R/dist-5.0.1-good"
sha256sum "$R"/b5.0.0/* "$R"/b5.0.1/*
"$R/b5.0.0/fy" --version || true
"$R/b5.0.1/fy" --version || true
echo "BUILD DONE on $(hostname)"
