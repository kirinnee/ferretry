#!/usr/bin/env bash
set -euo pipefail

# Runs the proof on Linux in a NETWORK OF ITS OWN (an unprivileged user namespace): no packet leaves this computer, every name is
# answered by the proof's own counter on port 53, and nothing is installed or changed outside. `limit` memory, so that a face
# without end is ended like on a small device. Firefox and its driver come from the pinned nixpkgs, not from the system.
#   run-linux.sh <chrome|firefox> [prove.ts options]     (FACE_PROGRAM=cost.ts: what a drawing costs)
root="$(git rev-parse --show-toplevel)"
cd "${root}"
browser="${1:?chrome or firefox}"
if [ "${browser}" = firefox ]; then
  rev="$(jq -r ".nodes[.nodes[.root].inputs.nixpkgs].locked.rev" flake.lock)"
  for name in firefox geckodriver; do
    out="$(nix build --no-link --print-out-paths "github:nixos/nixpkgs/${rev}#${name}" | head -1)"
    PATH="${out}/bin:${PATH}"
  done
  export PATH
fi
work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT
resolver="${work}/resolv.conf"
echo 'nameserver 127.0.0.1' >"${resolver}"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=face proof' -addext 'subjectAltName=IP:127.0.0.1' \
  -addext 'extendedKeyUsage=serverAuth' -keyout "${work}/key.pem" -out "${work}/cert.pem" 2>/dev/null
export resolver
# shellcheck disable=SC2016
exec_inside='
  ip link set lo up
  ip link add d0 type dummy && ip addr add 10.99.0.1/24 dev d0 && ip link set d0 up && ip route add default dev d0
  mount --bind "${resolver}" /etc/resolv.conf
  sysctl -qw net.ipv4.ip_unprivileged_port_start=0
  exec unshare --user --map-user=1000 --map-group=1000 bun "packages/app/tests/face-proof/${FACE_PROGRAM:-prove.ts}" "$@"
'
unshare --user --map-root-user --net --mount bash -euc "${exec_inside}" face-proof "$@" --dns-port 53 --rtc-address 10.99.0.1 \
  --cert "${work}/cert.pem" --key "${work}/key.pem"
