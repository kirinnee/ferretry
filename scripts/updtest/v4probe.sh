#!/bin/bash
# probe: what a v4 release needs to make an agent runtime (made-up, own home, own port, relay off)
set -u
D=/home/kirin/updtest/v4/4.297.4/bin
R=/home/kirin/updtest/runs/v4-probe-$$
mkdir -p $R/home $R/project
export FY_HOME=$R/home FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off
(cd $R/project && setsid $D/fyd --port 8131 > $R/fyd.log 2>&1 & echo $! > $R/pid)
sleep 6
export FY_URL=http://127.0.0.1:8131
echo "--- profile"; $D/fy profile --help 2>&1 | head -20
echo "--- profile ls"; $D/fy profile ls 2>&1 | head -20
echo "--- login add deepseek"; echo sk-made-up | $D/fy secret set DEEPSEEK_API_KEY 2>&1 | tail -1
$D/fy login add deepseek --id l-deepseek --env ANTHROPIC_BASE_URL=http://127.0.0.1:1 2>&1 | head -3 | cut -c1-200
echo "--- runtime add try"; $D/fy runtime add --help 2>&1 | grep -i "profile" | head
$D/fy runtime add v4rt --credential l-deepseek --profile default --agent --yes 2>&1 | head -8 | cut -c1-300
echo "--- runtimes"; $D/fy runtimes 2>&1 | head -8 | cut -c1-250
P=$(cat $R/pid); if tr '\0' '\n' < /proc/$P/environ 2>/dev/null | grep -q "^FY_HOME=$R/home\$"; then kill -TERM $P; echo "ended my probe daemon $P"; fi
