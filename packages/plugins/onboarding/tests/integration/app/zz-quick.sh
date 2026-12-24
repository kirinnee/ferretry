O=packages/plugins/onboarding; T=./$O/tests/unit/app/setup-flow.test.tsx; F=$O/app/features/setup-flow
f() { grep -aE "^\(fail\)| pass$| fail$|error:|^[+-] |^Expected|^Received" | awk "!s[\$0]++" | cut -c1-230; }
u() { bun test --timeout 120000 --config=bunfig.unit.toml "$1" 2>&1 | f; }
echo "== new"; u ./$O/tests/unit
echo "== types"; ./scripts/validate/typecheck.sh 2>&1 | grep -a "error TS" | head
red() { echo "== RED $1"; sed -i "$2" "$F/$3"; git diff --stat -- $F | tail -1; u $T; git checkout -q -- $F; }
red "13 the plan clears nothing" "/if (state !== 'pending' && state !== 'later') nowSaved/s/nowSaved/void String/" use-setup-flow.ts
red "14 leaving with nothing open keeps the old line" "s/^      if (flow.target === undefined) return;/      if (flow.target === undefined || flow.unsaved.length === 0) return;/" setup-flow.tsx
red "15 the project button says nothing" "/leave.current?.();/d" end-page.tsx
red "11 the main button says nothing" "/^    onLeave?.();/d" end-page.tsx
echo ALL-DONE
