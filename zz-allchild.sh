#!/usr/bin/env bash
# Throwaway: every check for one sha.
set -u
sum() { grep -aE "\(fail\)|^ *[0-9]+ (pass|fail|skip)$|^error:" "$2" | sort | uniq -c | sed "s/^/A|$1|/" | cut -c1-220 | tail -20; }
bash scripts/validate/typecheck.sh > t.log 2>&1; echo "A|types|rc=$?"; grep -a "error TS" t.log | head -5
bun test --config=bunfig.unit.toml --timeout 120000 --coverage --coverage-reporter=lcov --coverage-dir=covx ./packages/core/kernel/tests/unit ./packages/plugins/mcp/tests/unit ./packages/plugins/voice/tests/unit > u.log 2>&1; echo "A|units|rc=$?"; sum units u.log
awk '/^SF:/{f=$0} /^DA:/{split(substr($0,4),a,","); if (f ~ /host\/plugin-child.ts/) print "A|cov|" a[1] "=" a[2]}' covx/lcov.info | tr '\n' ' '; echo
bun test --config=bunfig.unit.toml --timeout 120000 ./scripts > s.log 2>&1; echo "A|scripts|rc=$?"; sum scripts s.log
bun test --config=bunfig.int.toml --timeout 120000 ./packages/core/kernel/tests/integration ./packages/plugins/mcp/tests/integration ./packages/plugins/voice/tests/integration > i.log 2>&1; echo "A|int|rc=$?"; sum int i.log
bunx knip > k.log 2>&1; echo "A|knip|rc=$?"; bunx knip --config knip.production.ts > kp.log 2>&1; echo "A|knip-prod|rc=$?"; tail -3 k.log kp.log | cut -c1-200 | sed 's/^/K|/'
./scripts/validate/rebuild-checks.sh > r.log 2>&1; echo "A|rebuild-checks|rc=$?"; tail -4 r.log | cut -c1-220 | sed 's/^/R|/'
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh > c.log 2>&1; echo "A|compile|rc=$?"
CODEX_SIT_REQUIRED=1 bash scripts/ci/test.sh sit > sit.log 2>&1; echo "A|sit|rc=$?"; sum sit sit.log; grep -a "highest .* MiB\|compiled fyd" sit.log | cut -c1-200 | sed 's/^/A|sit|/'
