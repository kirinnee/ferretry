#!/usr/bin/env bash
# Throwaway: the compiled rows on the old child, then on the new one.
set -u
T=packages/core/kernel/tests/sit/host/compiled-fyd-check.sit.test.ts
build() { COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1; }
rows() { FYD_BIN=$PWD/dist/bin/fyd-linux-x64-baseline CI=true bun test --config=bunfig.sit.toml --timeout 200000 $T 2>&1 | grep -aE "exit [0-9]+, highest|\((pass|fail)\)|^ *[0-9]+ (pass|fail|skip)$|Expected|Received|rror" | sed "s/^/P|$1|/"; }
ls bunfig*.toml | tr '\n' ' '
git show 91848da715b0cc38006deb806720d13ae8e8fc7a:packages/core/kernel/host/plugin-child.ts > packages/core/kernel/host/plugin-child.ts; git diff --stat; build; rows old
git checkout -q -- packages/core/kernel/host/plugin-child.ts; build; rows new
