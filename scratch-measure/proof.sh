f=packages/app/tests/integration/mobile-pages.visual.test.ts
v=packages/plugins/board/app/views/board-page.tsx
run() { bun test --config=bunfig.int.toml --timeout 120000 $f 2>&1 | grep -aE "^\(fail\)|^ *[0-9]+ (pass|fail)|^Ran |lazy view broken" | cut -c1-170; }
echo "### A clean (builds, fills the cache)"
run
echo "### B a lazy view throws when it is loaded (the cache must NOT serve the old bundle)"
printf "\nthrow new Error('lazy view broken');\n" >>$v
run
git checkout -q -- $v
echo "### C restored"
run
