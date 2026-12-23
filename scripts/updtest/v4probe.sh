#!/bin/bash
set -u
D=/home/kirin/updtest/v4/4.297.4/bin
R=/home/kirin/updtest/runs/v4-probe-$$
mkdir -p $R/home $R/project
export FY_HOME=$R/home FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off
(cd $R/project && setsid $D/fyd --port 8131 > $R/fyd.log 2>&1 & echo $! > $R/pid)
sleep 6
export FY_URL=http://127.0.0.1:8131
echo "--- build help"; $D/fy profile build --help 2>&1 | head -30 | cut -c1-180
echo "--- layers"; $D/fy component --help 2>&1 | head -14 | cut -c1-160; $D/fy instructions ls 2>&1 | head -5
echo sk-made-up | $D/fy secret set DEEPSEEK_API_KEY >/dev/null 2>&1
$D/fy login add deepseek --id l-deepseek --env ANTHROPIC_BASE_URL=http://127.0.0.1:1 >/dev/null 2>&1
echo "--- build bare"; $D/fy profile build p1 2>&1 | head -5 | cut -c1-250
echo "--- ls"; $D/fy profile ls 2>&1 | head -5
$D/fy runtime add v4rt --credential l-deepseek --profile p1 --agent --yes 2>&1 | head -6 | cut -c1-250
echo "--- runtimes"; $D/fy runtimes 2>&1 | head -6 | cut -c1-250
P=$(cat $R/pid); if tr '\0' '\n' < /proc/$P/environ 2>/dev/null | grep -q "^FY_HOME=$R/home\$"; then kill -TERM $P; echo "ended my probe daemon $P"; fi
