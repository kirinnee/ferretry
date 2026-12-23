SHA=$1; NAME=$2
K=cw-${SHA:0:10}
bash scripts/updtest/addtree.sh $K $SHA >/dev/null 2>&1
bash scripts/updtest/run-crash.sh $K $NAME 2>&1 | grep -av "^direnv"
