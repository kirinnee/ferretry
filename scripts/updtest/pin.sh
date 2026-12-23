bash scripts/updtest/addtree.sh pfix7 813c30ff44b81c0334be2b62a743f3f51db11e09 >/dev/null 2>&1
UT_SCRIPT=pin.ts UT_PORT=7595 bash scripts/updtest/run-five.sh pfix7 x pin-pfix7b 2>&1 | grep -av "^FIVE\|^\[remote"
