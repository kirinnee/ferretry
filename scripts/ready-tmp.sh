#!/usr/bin/env bash
set -u
export FY_PREFLIGHT_BASE=bcddccd55139e4fd3eaa782110708213c03443bd
rc=0
echo "##STEP preflight"; ./scripts/ci/preflight.sh || rc=1
echo "##STEP knip"; ./node_modules/.bin/knip --config knip.ts || rc=1
echo "##STEP knip-production"; ./node_modules/.bin/knip --config knip.production.ts || rc=1
echo "##STEP typecheck"; ./scripts/validate/typecheck.sh || rc=1
echo "##STEP voice-unit"; bun test --config bunfig.unit.toml --timeout 120000 packages/plugins/voice/tests/unit || rc=1
echo "##STEP done rc=$rc"
exit $rc
