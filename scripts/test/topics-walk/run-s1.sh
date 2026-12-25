#!/bin/bash
# run-s1.sh (geary) — the data walk of round S1 on ONE server, in order: fill+age the home with the build that filled it, walk old/new/old (rows 1), plugins.yaml rows (row 3).
set -u
FILLSHA=8f7509d2e1a5c050a79ac5315a6e40d1fc06089a
OLDS=c90bea0081b350536da7e05f40ee51bbe0ec4f1d
NEWS=d8afcc0c127499a0f7b62c3168b137c57fabcf98
echo "== A fill"
AGE_WAIT=300 bash scripts/test/topics-walk/run-fill.sh $FILLSHA s1home 2>&1 | grep -aE "^(PASS|FAIL|TAR|# T2 |# daemon|# [0-9]+ s|counts-0)"
TAR="$HOME/runs/topics-home/s1home/filled-$FILLSHA.tar"
echo "== B walk (rows 1)"
bash scripts/test/topics-walk/run-walk.sh $OLDS $NEWS "$TAR" s1 --stand 75 --long 75 2>&1 | grep -aE "^(# stop|# TABLE|DIFF|ROW|walk exit|head)" | cut -c1-600
echo "== C plugins.yaml (row 3)"
bash scripts/test/topics-walk/run-s1rows.sh $OLDS $NEWS "$TAR" 2>&1 | grep -aE "^(SAYS|ROW3)" | cut -c1-500
