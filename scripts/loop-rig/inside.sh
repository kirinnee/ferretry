#!/bin/sh
# inside.sh <out> <claude>: runs with loopback only. It refuses to start when anything outside can be reached.
set -u; umask 022 # the server gives new folders to the group too, and Ferretry starts no ferret in a home others can write to
OUT=$1; C=$2
for name in api.anthropic.com ferretry-hosted-relay.kirinnee97.workers.dev; do
  at=$(getent hosts "$name" | cut -d" " -f1 | sort -u); echo "outside name $name -> $at"; [ "$at" = 127.0.0.1 ] || exit 9
done
if curl -s -m 5 -o /dev/null http://1.1.1.1; then echo 'the internet can be reached: not started'; exit 9; else echo 'the internet cannot be reached: good'; fi
id; ls -ld / /tmp "${TMPDIR:-/tmp}"
bun scripts/loop-rig/online.ts & OP=$!; sleep 1; if curl -s -m 3 -o /dev/null telnet://127.0.0.1:443 </dev/null || [ $? -eq 28 ]; then echo "443 answers"; else echo "443 does not answer"; fi
PORT=$((17900 + $$ % 900)); bun scripts/loop-rig/model.ts $PORT > "$OUT/model.out" 2>&1 & MP=$!
sh scripts/loop-rig/mkwrap.sh "$C" $PORT "$OUT/wrap.sh"
timeout "${RIG_SECONDS:-900}" bun scripts/loop-rig/rig.ts "$OUT/wrap.sh" "$OUT"; rc=$?
kill $MP $OP; echo '--- model'; grep '"main":true' "$RIG_LOG" | cut -c1-1300 | tail -60; exit $rc
