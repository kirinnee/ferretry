O=packages/plugins/onboarding; T=./$O/tests/unit/app/setup-flow.test.tsx; F=$O/app/features/setup-flow
f() { grep -aE "^\(fail\)| pass$| fail$|error:|^[+-] |^Expected|^Received" | awk "!s[\$0]++" | cut -c1-230; }
u() { bun test --timeout 120000 --config=bunfig.unit.toml "$1" 2>&1 | f; }
echo "== new"; u ./$O/tests/unit
echo "== types"; ./scripts/validate/typecheck.sh 2>&1 | grep -a "error TS" | head
red() { echo "== RED $1"; sed -i "$2" "$F/$3"; git diff --stat -- $F | tail -1; u $T; git checkout -q -- $F; }
red "13 per act: sent all the same" "/if (changeAuthorityOf(may).kind !== 'open') return;/d" use-answers.ts
red "17 locked: sent without waiting" "s/const may = await grants()/const may = { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] }; void grants()/" use-answers.ts
echo ALL-DONE
