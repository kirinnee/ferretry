#!/usr/bin/env bash
# Mechanics check of the recording forwarder with NO outside address (unshare -rn): the forward must fail and be recorded as such.
set -u
D="$(cd "$(dirname "$0")" && pwd)"
T=$(mktemp -d)
cat > "$T/in.sh" <<INNER
ip link set lo up
REC=$T/rec.jsonl bun $D/record-forward.ts &
sleep 2
bun -e 'const r = await fetch("http://127.0.0.1:18599/oauth/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: "x", refresh_token: "made-up" }) }); console.log("client got status", r.status, await r.text());'
echo "--- record:"; cat $T/rec.jsonl
kill %1
INNER
unshare -rn bash "$T/in.sh" 2>&1 | head -12
bash -n "$D/record-inner.sh" && echo "record-inner syntax ok"
