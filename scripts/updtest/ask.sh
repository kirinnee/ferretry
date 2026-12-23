SHA=$1; NAME=${2:-ask-1}
NK=sw-${SHA:0:10}
bash scripts/updtest/addtree.sh $NK $SHA >/dev/null 2>&1
UT_SCRIPT=ask.test.ts UT_VW=${UT_VW:-390} UT_RUNIN=$NK UT_PORT=${UT_PORT:-7661} bash scripts/updtest/run-ask.sh $NK $NK $NAME 2>&1 | grep -av "^direnv"
