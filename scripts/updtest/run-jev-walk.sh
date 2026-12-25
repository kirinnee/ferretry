#!/usr/bin/env bash
# run-jev-walk.sh <cbin folder> <runName> <jev mode stuck|working> <port> <jev port> <wait secs>: the judge hang row (e34) in a private mount namespace where api.typesafe.ai means 127.0.0.1 (a made-up Jev answers there). Needs sudo; nothing outside the namespace changes.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
H=$(mktemp /tmp/jev-hosts.XXXXXX); cat /etc/hosts > "$H"; printf '127.0.0.1 api.typesafe.ai\n::1 api.typesafe.ai\n' >> "$H"
exec sudo -E unshare -m bash -c "mount --bind $H /etc/hosts && exec runuser -p -u kirin -- env UT_JEV_MODE=$3 UT_PORT=$4 UT_JEV_PORT=$5 UT_WAIT=$6 bash $HERE/run-rp-ten.sh $1 $2 e34"
