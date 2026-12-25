#!/bin/sh
# sealed.sh <out> <uid> <gid> <command...>: runs in a user, network and mount space of its own (see run.sh).
# In a user space every folder of root shows a stranger as its owner, and Ferretry rightly refuses to put a ferret below one: so / and /tmp
# are fresh here and belong to us, and everything else is mounted from the server as it is.
set -eu
OUT=$1; U=$2; G=$3; shift 3
HERE=$(pwd); N=$OUT/root; T=${TMPDIR:-/tmp}
echo 0 > /proc/sys/net/ipv4/ip_unprivileged_port_start
ip link set lo up; ip addr add 10.99.0.1/32 dev lo
mkdir -p "$N"; mount -t tmpfs -o mode=755 tmpfs "$N"
for d in nix usr etc dev proc sys run var home/kirin; do [ -d "/$d" ] || continue; mkdir -p "$N/$d"; mount --rbind "/$d" "$N/$d"; done
for d in bin sbin lib lib64; do if [ -L "/$d" ]; then ln -s "$(readlink "/$d")" "$N/$d"; elif [ -d "/$d" ]; then mkdir "$N/$d"; mount --rbind "/$d" "$N/$d"; fi; done
mkdir -p "$N$T"; [ "$T" = /tmp ] && { echo 'the run has no temporary folder of its own'; exit 9; }; chmod 1777 "$N/tmp"; mount --rbind "$T" "$N$T"
mount --bind "$OUT/hosts" "$N/etc/hosts"
mkdir "$N/old"; cd "$N"; pivot_root . old; cd /; umount -l /old; rmdir /old; cd "$HERE"
exec unshare --user --map-user="$U" --map-group="$G" "$@"
