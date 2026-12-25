#!/usr/bin/env bash
# wb.sh <key> <older sha> <union sha (4869 + 4894, merged with git alone)> <port>: builds both once, then walks the way back on one throwaway home
set -u
KEY=$1; BASE=$2; UN=$3; PORT=$4 TREE=${5:-$1-new}; export UT_TREES=/home/kirin/updtest; H=$(cd "$(dirname "$0")" && pwd)
for each in "$KEY-new $UN" "$KEY-old $BASE"; do set -- $each
  [ -x $UT_TREES/cbin/$2/fyd ] || flock /tmp/ut-fin.lock bash $H/prep-one.sh $1 $2 | tail -1
  [ -x $UT_TREES/cbin/$2/fyd ] || { echo "no build of $2"; tail -5 $UT_TREES/cbin/$2/compile.log 2>/dev/null; exit 3; }
  echo $2 > $UT_TREES/cbin/$2/BUILT-FROM-SHA; echo "BUILD $2 $(sha256sum $UT_TREES/cbin/$2/fyd | cut -c1-16)"
done
export UT_OLD=$UT_TREES/cbin/$BASE; UT_WALK=wayback bash $H/run-wp.sh $UT_TREES/cbin/$UN $KEY $TREE $PORT; grep -q "WAYBACK GREEN" $UT_TREES/runs/$KEY/report.txt
