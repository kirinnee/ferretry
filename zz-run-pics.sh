set -u
OUT=/home/kirin/runs/pics-fb-$(date +%H%M%S)
mkdir -p "$OUT"
OLDP=packages/plugins/projects-old
mkdir -p $OLDP/tests/integration/app/fixtures
git archive 0a285370b7 packages/plugins/projects/app packages/plugins/projects/contract | tar -x -C "$OUT"
cp -r "$OUT/packages/plugins/projects/app" "$OUT/packages/plugins/projects/contract" $OLDP/
rm -rf "$OUT/packages"
cp packages/plugins/projects/tests/integration/app/fixtures/zz-bar-scene.tsx $OLDP/tests/integration/app/fixtures/
cp -r $PWD/packages/plugins/projects/node_modules $OLDP/node_modules 2>/dev/null || ln -s $PWD/packages/plugins/projects/node_modules $OLDP/node_modules
echo "OUT=$OUT"
FY_PICS_DIR=$OUT FY_OLD_ROOT=$PWD/$OLDP/tests/integration/app bun test --config=bunfig.int.toml --timeout 600000 packages/plugins/projects/tests/integration/app/zz-bar-pics.test.ts 2>&1 | tail -40
ls -la $OUT | head -60
