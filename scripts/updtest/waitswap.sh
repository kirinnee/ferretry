OLD_SHA=$1; NEW_SHA=$2; NAME=${3:-ws-1}
NK=sw-${NEW_SHA:0:10}; OK=sw-${OLD_SHA:0:10}
bash scripts/updtest/addtree.sh $OK $OLD_SHA >/dev/null 2>&1
bash scripts/updtest/addtree.sh $NK $NEW_SHA >/dev/null 2>&1
UT_SCRIPT=waitswap.ts UT_RUNIN=$OK UT_PORT=${UT_PORT:-7871} bash scripts/updtest/run-swap.sh $OK $NK $NAME 2>&1 | grep -av "^direnv"
