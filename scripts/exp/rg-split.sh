#!/usr/bin/env bash
# shellcheck disable=all
set -u
T=./scripts/test/swept.sh
F=$(ls ./scripts/validate/release-guards*.test.ts)
s=$(date +%s)
$T bun test --parallel=7 --no-isolate $F >$OUT/log 2>&1
echo "7 files side by side: $(($(date +%s) - s)) s rc=$? $(grep -aE '^ *[0-9]+ (pass|fail)' $OUT/log | tr -s ' \n' ' ') load $(cut -d' ' -f1 /proc/loadavg)"
grep -aE '^\(fail\)' $OUT/log | cut -c1-200 | head
s=$(date +%s)
./scripts/validate/release-guards.sh
echo "gate alone rc=$? $(($(date +%s) - s)) s"
