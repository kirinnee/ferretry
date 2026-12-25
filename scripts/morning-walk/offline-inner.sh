#!/usr/bin/env bash
# Runs INSIDE `unshare -rn`: no address outside this machine exists here. Only loopback comes up, with the refusal stand-in.
ip link set lo up
echo "outside reachable? $( (timeout 3 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443' 2>/dev/null && echo YES) || echo no )"
STUB_HITS="${STUB_HITS:-/tmp/stub-hits.txt}" bun "$(dirname "$0")/stub-refusal.ts" &
STUB=$!
sleep 2
export CODEX_REFRESH_TOKEN_URL_OVERRIDE=http://127.0.0.1:18599/oauth/token
bun "$(dirname "$0")/wardmenu.ts" "$@"
rc=$?
kill "$STUB" 2>/dev/null
echo "stub hits: $(wc -l < "${STUB_HITS}" 2>/dev/null || echo 0)"
exit $rc
