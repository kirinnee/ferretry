#!/usr/bin/env bash
# shellcheck disable=all
# what one scene build costs, cold and warm, and what the warm cost is made of
set -u
E=$PWD/packages/plugins/registry/tests/integration/app
cd $E
entry=$(ls fixtures/*scene.tsx | head -1)
B=$OLDPWD/packages/app/tests/support/browser/build-scene.ts
t() {
  local s=$(date +%s%N)
  "$@" >/dev/null 2>&1
  echo "$((($(date +%s%N) - s) / 1000000)) ms  ${LABEL}"
}
echo "entry $entry load $(cat /proc/loadavg)"
for i in 1 2 3; do
  C=$(mktemp -d)
  export FY_TEST_SCENE_CACHE=$C
  LABEL="cold build" t bun $B --out $C/out --entry $entry
  LABEL="same scene again (warm)" t bun $B --out $C/out --entry $entry
  e2=$(ls ../../../../board/tests/integration/app/fixtures/*scene.tsx | head -1)
  LABEL="second scene, warm stylesheet" t bun $B --out $C/out2 --entry $e2
done
LABEL="bun -e 0" t bun -e 0
LABEL="import postcss+tailwind+config only" t bun -e "await import('$OLDPWD/packages/app/tests/support/browser/scene-tailwind.ts'); await import('postcss'); await import('tailwindcss')"
cat >/tmp/hash-$$.ts <<X
import { hashFixtureInputs, sceneInputEnv, sceneInputPatterns } from '$OLDPWD/packages/app/tests/support/browser/fixture-inputs.ts';
const s = performance.now(); await hashFixtureInputs({ workspace: '$OLDPWD', patterns: sceneInputPatterns, env: sceneInputEnv() }); console.log('hash ms', (performance.now()-s).toFixed(0));
X
for i in 1 2 3; do bun /tmp/hash-$$.ts; done
rm /tmp/hash-$$.ts
ls -la $C/out $C/out2
cd $OLDPWD
