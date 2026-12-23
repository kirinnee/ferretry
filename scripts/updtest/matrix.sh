bash scripts/updtest/addtree.sh pfix7 813c30ff44b81c0334be2b62a743f3f51db11e09 >/dev/null 2>&1
run() { # <label> <program> <preset>
  echo "######## $1"
  UT_PRESET=$3 UT_PORT=7591 bash scripts/updtest/run-five.sh pfix7 $2 m-$1 2>&1 | grep -a "model-list\|FIVE MESSAGES\|^[1-5] | \|^n | \|MODELS ASKED\|model turns\|NOT RUN\|start:\|runtime\|login add\|first turn\|Error\|exit "
}
run strict-deepseek strict deepseek
run claude-deepseek claude deepseek
run claude-zai claude zai-glm
run claude-minimax claude minimax
run claude-openrouter claude openrouter
run codex-nomodel codex ""
