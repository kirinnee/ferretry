#!/usr/bin/env bash
# THROWAWAY: fetches the pinned Claude Code (SHA-256 checked), then runs the driver with no way out of this computer when the kernel allows it.
set -eu
v=${M_VER:-2.1.353}; meta=$(curl -fsSL "https://registry.npmjs.org/@anthropic-ai%2fclaude-code-linux-x64/$v"); url=$(jq -r .dist.tarball <<<"$meta"); want=$(jq -r .dist.integrity <<<"$meta")
d=$(mktemp -d); curl -fsSL "$url" -o "$d/c.tgz"; got="sha512-$(openssl dgst -sha512 -binary "$d/c.tgz" | base64 -w0)"; [ "$got" = "$want" ] || { echo "hash differs"; exit 9; }; tar -xzf "$d/c.tgz" -C "$d" package/claude
export M_CLAUDE=$d/package/claude M_CODEX=$CODEX_SIT_BINARY
"$M_CLAUDE" --version; "$M_CODEX" --version
if unshare -rn true 2>/dev/null; then echo "network: a namespace with loopback only"
  unshare -rn bash -c 'ip link set lo up 2>/dev/null || ifconfig lo up; exec unshare -U --map-user=1000 --map-group=1000 bun scripts/test/measure-remove/driver.ts'
else echo "network: closed by proxy variables only"; bun scripts/test/measure-remove/driver.ts; fi
