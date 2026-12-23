#!/usr/bin/env bash
set -u
for pair in BASE:bdf7b8c52fec98451bee8c2147972ce708e93159 NEW:c90407744b90f400204bf0b27a89ba73709cc27b; do
  git checkout -q "${pair#*:}" -- packages/plugins/voice || exit 1
  echo "SMALL|== $pair warm-route-files=$(ls packages/plugins/voice/daemon/lib/stream/warm.ts 2>/dev/null | wc -l)"
  RIG_LABEL=${pair%%:*} RIG_CPUS=4 RIG_REPEATS=4 bash zz-cold-run.sh
done
