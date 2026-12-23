#!/usr/bin/env bash
set -u
for pair in BASE:331c4d89b74c23e2b1e609cabd4cb7ff93e24751 JOIN:8a09679de3a360b03f19cbbbc9868f6cf4f1aaa8; do
  git checkout -q "${pair#*:}" -- packages/plugins/voice || exit 1
  echo "SMALL|== $pair warm-route-files=$(ls packages/plugins/voice/daemon/lib/stream/warm.ts 2>/dev/null | wc -l)"
  RIG_LABEL=${pair%%:*} RIG_CPUS=4 RIG_REPEATS=5 bash zz-cold-run.sh
done
