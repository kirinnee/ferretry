#!/usr/bin/env bash
# wb.sh <key> <base sha> <4869 sha> <4894 sha> <port>: builds the union and the base once, then walks the way back on one throwaway home
set -u
KEY=$1; BASE=$2; A=$3; B=$4; PORT=$5; export UT_TREES=/home/kirin/updtest; H=$(cd "$(dirname "$0")" && pwd)
M=$(flock /tmp/ut-fin.lock bash $H/prep-merge.sh $KEY $BASE $A $B 2>&1 | tail -1); echo "$M"; UN=$(echo "$M" | sed -n 's/^MERGED [^ ]* \([0-9a-f]\{40\}\).*/\1/p'); [ -n "$UN" ] || exit 3
[ -x $UT_TREES/cbin/$BASE/fyd ] || { flock /tmp/ut-fin.lock bash $H/prep-one.sh $KEY-old $BASE | tail -1; }; echo $BASE > $UT_TREES/cbin/$BASE/BUILT-FROM-SHA; [ -x $UT_TREES/cbin/$BASE/fyd ] || { echo "no older build"; exit 3; }
export UT_OLD=$UT_TREES/cbin/$BASE; UT_WALK=wayback bash $H/run-wp.sh $UT_TREES/cbin/$UN-normal $KEY $KEY $PORT; grep -q "WAYBACK GREEN" $UT_TREES/runs/$KEY/report.txt
