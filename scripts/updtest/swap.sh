OLD_SHA=${1:-21c52784ee1b3a055b491ee64568baea4d9c4a88}; NEW_SHA=$2; NAME=${3:-swap-1}
NK=sw-${NEW_SHA:0:10}; OK=sw-${OLD_SHA:0:10}
bash scripts/updtest/addtree.sh $OK $OLD_SHA >/dev/null 2>&1
bash scripts/updtest/addtree.sh $NK $NEW_SHA >/dev/null 2>&1
UT_PORT=${UT_PORT:-7631} bash scripts/updtest/run-swap.sh $OK $NK $NAME 2>&1 | grep -av "^direnv"
