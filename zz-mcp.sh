#!/usr/bin/env bash
set -u
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
RIG_FYD=$PWD/dist/bin/fyd-linux-x64-baseline bun test --config=bunfig.int.toml --timeout 60000 packages/plugins/mcp/tests/integration/wrapper-process.test.ts > m.log 2>&1
grep -aE "\((pass|fail)\)|^ *[0-9]+ (pass|fail|skip)$|rror:|Expected|Received" m.log | sed 's/^/W|/'; grep -aE "^CHILD|^SERVER GOT" m.log | sort | uniq -c | sed 's/^/W|/' | cut -c1-260
