SHA=$1; NAME=$2; BASE=${3:-}
K=cw-${SHA:0:10}
bash scripts/updtest/addtree.sh $K $SHA >/dev/null 2>&1
if [ -n "$BASE" ]; then bash scripts/updtest/addtree.sh cw-${BASE:0:10} $BASE >/dev/null 2>&1; export UT_BASE_KEY=cw-${BASE:0:10}; fi
bash scripts/updtest/run-crash.sh $K $NAME 2>&1 | grep -av "^direnv"
