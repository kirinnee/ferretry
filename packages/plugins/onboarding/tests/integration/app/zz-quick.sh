O=packages/plugins/onboarding; T=./$O/tests/unit/app/setup-flow.test.tsx; F=$O/app/features/setup-flow
f() { grep -aE "^\(fail\)| pass$| fail$|error:|^[+-] |^Expected|^Received" | awk "!s[\$0]++" | cut -c1-230; }
u() { bun test --timeout 120000 --config=bunfig.unit.toml "$@" 2>&1 | f; }
echo "== new"; u ./$O/tests/unit ./packages/app/tests/unit/shell/name-machine.test.tsx
echo "== types"; ./scripts/validate/typecheck.sh 2>&1 | grep -a "error TS" | head
red() { echo "== RED $1"; sed -i "$2" "$3"; git diff --stat | tail -1; u ${4:-$T}; git checkout -q -- packages; }
red "13 19 the page does not wait for it" "s/ \&\& !flow.redoing//" $F/setup-flow.tsx
red "25 all is said to be set with answers unsaved" "s/: unsaved.length > 0 \&\& !failedRead/: unsaved.length > 0 \&\& unsure \&\& !failedRead/" $F/end-page.tsx
echo ALL-DONE
