#!/usr/bin/env bash
# shellcheck disable=all
set -u
entry=$PWD/packages/app/tests/integration/$(rg -o "fixtures/[a-z0-9-]+\.tsx" packages/app/tests/integration/mobile-pages.visual.test.ts | head -1)
echo "entry $entry"
export FY_TEST_EXP_BUILT=1 FY_TEST_SCENE_CACHE=$OUT/cache FY_SCENE_WARM_LOG=1
rm -rf $OUT/cache
cd packages/app
for r in first second; do
  s=$(date +%s%N)
  bun --smol tests/support/browser/serve-scene.ts --entry $entry >$OUT/o 2>$OUT/e &
  p=$!
  for i in $(seq 1 300); do
    [ -s $OUT/o ] && break
    kill -0 $p 2>/dev/null || break
    sleep 0.2
  done
  echo "$r: $((($(date +%s%N) - s) / 1000000)) ms  $(head -c 200 $OUT/o)"
  head -c ${ERR:-1800} $OUT/e
  kill $p 2>/dev/null
done
ls -la $OUT/cache/*/*/assets 2>/dev/null | sort -k5 -rn | head -5
ls $OUT/cache/*/*/assets | wc -l
