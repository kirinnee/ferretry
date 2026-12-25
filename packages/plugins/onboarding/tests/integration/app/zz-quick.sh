O=packages/plugins/onboarding; T=./$O/tests/unit/app/setup-flow.test.tsx; F=$O/app/features/setup-flow
f() { grep -aE "^\(fail\)| pass$| fail$|error:|^[+-] |^Expected|^Received" | awk "!s[\$0]++" | cut -c1-230; }
u() { bun test --timeout 120000 --config=bunfig.unit.toml "$@" 2>&1 | f; }
echo "== new"; u ./$O/tests/unit ./packages/app/tests/unit/shell/name-machine.test.tsx
echo "== types"; ./scripts/validate/typecheck.sh 2>&1 | grep -a "error TS" | head
red() { echo "== RED $1"; sed -i "$2" "$3"; git diff --stat | tail -1; u ${4:-$T}; git checkout -q -- packages; }
red "13 per act: sent all the same" "s/if (!(await maySend())) return;/await maySend();/" $F/use-answers.ts
red "14 per act: saved all the same" "s/if (may) redo();/redo();/" $F/use-setup-flow.ts
red "17 locked: sent without waiting" "s/const may = await grants()/const may = { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] }; void grants()/" $F/use-answers.ts
red "18 the save is not run again" "s/if (may) redo();//" $F/use-setup-flow.ts
red "19 the page does not wait for it" "s/ \&\& !flow.redoing//" $F/setup-flow.tsx
red "20 open setup does not save it" "s/ \&\& !owed(step)//" $F/use-setup-flow.ts
red "21 Try all again sends only the record" "s/if (left.size > 0) setPressed(true);//" $F/use-answers.ts
red "23 Try all again does not wait for the running one" "s/^    toSettle.length === 0 \&\&$/    true \&\&/" $F/use-setup-flow.ts
red "24 a short cut is no return" "s/lost.current = seen.current;//" $F/use-away.ts
red "25 all is said to be set with answers unsaved" "s/: unsaved.length > 0 \&\& !failedRead/: unsaved.length > 0 \&\& unsure \&\& !failedRead/" $F/end-page.tsx
red "22 not read is called found" "s/decided.current?.('unread')/decided.current?.('named')/" packages/app/src/shell/name-machine.tsx ./$O/tests/unit/app/shell-pages.test.tsx
echo ALL-DONE
