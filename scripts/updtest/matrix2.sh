SHA=${1:-3e99398f43c7d8c20e8b5ae59d1685348e40157f}; K=${2:-pfix8}
bash scripts/updtest/addtree.sh $K $SHA >/dev/null 2>&1
for p in deepseek zai-glm minimax openrouter; do
  echo "######## $K claude $p"
  UT_PRESET=$p UT_PORT=7596 bash scripts/updtest/run-five.sh $K claude m2-$K-$p 2>&1 | grep -a "login add\|login test\|model-list\|runtime for\|start:\|NOT RUN\|MODELS ASKED\|FIVE MESSAGES IN\|^[1-5] | "
done
