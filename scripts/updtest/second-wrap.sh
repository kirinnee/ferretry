#!/usr/bin/env bash
# second-wrap.sh <cbin> <name> <rows> <port>: run the rig inside its own network namespace together with a SECOND made-up daemon in the DEFAULT place (port 7457, default FY_HOME under a throwaway HOME); counts what that second daemon got before and after.
set -u
CB=$1; NAME=$2; ROWS=$3; PORT=$4
HERE=$(cd "$(dirname "$0")" && pwd)
exec unshare -Urn bash -c '
set -u
CB=$1; NAME=$2; ROWS=$3; PORT=$4; HERE=$5
ip link set lo up 2>/dev/null || true
T=$(mktemp -d /tmp/second-XXXXXX); mkdir -p $T/defhome
( env -i PATH=/usr/bin:/bin HOME=$T/defhome LANG=C.UTF-8 FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off FY_MODEL_CATALOG=off FY_LOCAL_MODELS=off $CB/fyd > $T/second.log 2>&1 & echo $! > $T/second.pid )
sleep 20
count() { local files; files=$(find $T/defhome -type f -not -path "*/logs/*" 2>/dev/null | wc -l); local bytes; bytes=$(find $T/defhome -type f -not -path "*/logs/*" -printf "%s\n" 2>/dev/null | awk "{s+=\$1} END{print s+0}"); local tok; tok=$(find $T/defhome -name admin-token | head -1); local aud="no-token"; if [ -n "$tok" ]; then aud=$(bun -e "const t=(await Bun.file(\"$tok\").text()).trim(); const r=await fetch(\"http://127.0.0.1:7457/v1/audit\",{headers:{authorization:\"Bearer \"+t}}); const x=await r.text(); console.log(\"audit HTTP \"+r.status+\" bytes \"+x.length+\" events \"+((x.match(/\"event\"/g)||[]).length)); const q=await fetch(\"http://127.0.0.1:7457/v1/ferrets\",{headers:{authorization:\"Bearer \"+t}}); console.log(\"ferrets HTTP \"+q.status+\" \"+(await q.text()).length)" 2>&1 | tr "\n" " "); fi; echo "$1: second daemon pid $(cat $T/second.pid) alive=$([ -d /proc/$(cat $T/second.pid) ] && echo y || echo n); files $files bytes $bytes; $aud; log lines $(wc -l < $T/second.log)"; }
count BEFORE
bash $HERE/run-rp-ten.sh $CB $NAME $ROWS
count AFTER
kill -TERM $(cat $T/second.pid) 2>/dev/null
' _ "$CB" "$NAME" "$ROWS" "$PORT" "$HERE"
