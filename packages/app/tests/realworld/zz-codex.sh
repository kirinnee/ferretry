#!/usr/bin/env bash
cd "$(dirname "$0")/../../../plugins/codex" || exit 1
mkdir -p tests/sit; cp ../../app/tests/realworld/zz-codex.test.ts tests/sit/zz-codex.test.ts; cp ../../app/tests/realworld/zz-rules.md tests/sit/zz-rules.md
[ -x "$CODEX_SIT_BINARY" ] || echo "NO CODEX"
for own in $SIZES; do echo "=== own part $own"; OWN=$own bun test --timeout 200000 ./tests/sit/zz-codex.test.ts 2>&1 | grep -aE "CODEX|AGENTS|pass$|fail$|skip$|error:" | cut -c1-300; done
echo "CODEX DONE"
