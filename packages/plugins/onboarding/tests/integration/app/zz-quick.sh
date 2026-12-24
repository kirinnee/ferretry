O=packages/plugins/onboarding; T=./$O/tests/unit/app/setup-flow.test.tsx; F=$O/app/features/setup-flow
f() { grep -aE "^\(fail\)| pass$| fail$|error:" | sort -u | cut -c1-230; }
echo "== new"; bun test --timeout 120000 --config=bunfig.unit.toml $T 2>&1 | f
echo "== RED 12"; sed -i 's/plain: waiting, //' $F/end-page.tsx; git diff --stat -- $F | tail -1; bun test --timeout 120000 --config=bunfig.unit.toml $T 2>&1 | f; git checkout -q -- $F
echo "== RED 11"; sed -i '/^    onLeave?.();$/d' $F/end-page.tsx; git diff --stat -- $F | tail -1; bun test --timeout 120000 --config=bunfig.unit.toml $T 2>&1 | f; git checkout -q -- $F
echo ALL-DONE
