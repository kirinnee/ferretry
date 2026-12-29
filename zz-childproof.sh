#!/usr/bin/env bash
# Throwaway: the compiled rows on the old child, then on the new one.
set -u
T=packages/core/kernel/tests/sit/host/compiled-fyd-check.sit.test.ts
build() { COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1; }
rows() { FYD_BIN=$PWD/dist/bin/fyd-linux-x64-baseline CI=true bun test --config=bunfig.sit.toml --timeout 200000 $T 2>&1 | grep -aE "highest [0-9]|\((pass|fail)\)|^ *[0-9]+ (pass|fail|skip)$|Expected|Received|rror" | sed "s/^/P|$1|/"; }
ls bunfig*.toml | tr '\n' ' '
git show 91848da715b0cc38006deb806720d13ae8e8fc7a:packages/core/kernel/host/plugin-child.ts > packages/core/kernel/host/plugin-child.ts; git diff --stat; build; rows old
git checkout -q -- packages/core/kernel/host/plugin-child.ts; build; rows new
# The same rows started by a runner that holds a lot of memory, as in the whole SIT run.
cat > /tmp/fat-$$.ts <<'X'
const fat = new Uint8Array(1500 * 1024 * 1024).fill(1); (globalThis as { fat?: unknown }).fat = fat;
X
FYD_BIN=$PWD/dist/bin/fyd-linux-x64-baseline CI=true bun test --config=bunfig.sit.toml --preload /tmp/fat-$$.ts --timeout 200000 $T 2>&1 | grep -aE "highest [0-9]|\((pass|fail)\)|^ *[0-9]+ (pass|fail)$" | sed "s/^/P|new, big runner|/"; rm -f /tmp/fat-$$.ts
bash scripts/validate/typecheck.sh > /tmp/t.log 2>&1; echo "P|types|rc=$?"; grep -a "error TS" /tmp/t.log | head -5
for n in 1 2; do CODEX_SIT_REQUIRED=1 CLI_BIN=$(ls $PWD/dist/bin/fy-linux-x64-baseline) bash scripts/ci/test.sh sit > sit$n.log 2>&1; echo "P|sit$n|rc=$?"; grep -aE "^\(fail\)|^ *[0-9]+ (pass|fail|skip)$|highest [0-9]" sit$n.log | sort | uniq -c | sed "s/^/P|sit$n|/"; m=$(grep -an "^(fail) messages to" sit$n.log | head -1 | cut -d: -f1); [ -n "$m" ] && sed -n "$((m-45)),${m}p" sit$n.log | cut -c1-220 | sed "s/^/P|why|/"; done
