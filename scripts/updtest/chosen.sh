bash scripts/updtest/addtree.sh fy5 21c52784ee1b3a055b491ee64568baea4d9c4a88 >/dev/null 2>&1
UT_SCRIPT=chosen.ts UT_PORT=7621 bash scripts/updtest/run-five.sh fy5 x chosen-fy5 2>&1 | grep -a "CHOSEN MODEL\|^## \|^  POST\|^  fy new\|ALL REQUESTS\|DAEMON"
