bash scripts/updtest/addtree.sh pfix7 813c30ff44b81c0334be2b62a743f3f51db11e09 >/dev/null 2>&1
UT_PRESET=deepseek UT_PORT=7592 bash scripts/updtest/run-five.sh pfix7 strict m1-strict-deepseek 2>&1 | grep -a "model-list\|runtime\|login add\|start:\|NOT RUN\|MODELS ASKED\|^[1-5] | \|FIVE MESSAGES IN"
UT_PRESET=deepseek UT_PORT=7593 bash scripts/updtest/run-five.sh pfix7 strict m1-strict-deepseek-b 2>&1 | grep -a "start:" 
grep -a "model\|plan" /home/kirin/updtest/runs/m1-strict-deepseek/home/logs/fyd.log | tail -5 | cut -c1-400
