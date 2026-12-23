OLD_SHA=$1; NEW_SHA=$2; NAME=${3:-rl-1}
NK=sw-${NEW_SHA:0:10}; OK=sw-${OLD_SHA:0:10}
bash scripts/updtest/addtree.sh $OK $OLD_SHA >/dev/null 2>&1
bash scripts/updtest/addtree.sh $NK $NEW_SHA >/dev/null 2>&1
UT_SCRIPT=reload.test.ts UT_RUNIN=$OK UT_PORT=${UT_PORT:-7891} bash scripts/updtest/run-reload.sh $OK $NK $NAME 2>&1 | grep -av "^direnv"
