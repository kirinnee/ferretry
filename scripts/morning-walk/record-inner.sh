#!/usr/bin/env bash
# The ONE real run: forwarder + the walk. Codex's own stderr lines are teed to $WM_CODEX_STDERR_LOG by the shim.
REC="${REC:-/tmp/refusal-record.jsonl}" bun "$(dirname "$0")/record-forward.ts" &
FWD=$!
sleep 2
export CODEX_REFRESH_TOKEN_URL_OVERRIDE=http://127.0.0.1:18599/oauth/token
bun "$(dirname "$0")/wardmenu.ts" "$@"
rc=$?
kill "$FWD" 2>/dev/null
echo "recorded refusals: $(wc -l < "${REC}" 2>/dev/null || echo 0)"
exit $rc
