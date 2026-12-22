echo "HOST $(hostname) nproc=$(nproc) load $(cat /proc/loadavg)"
bun test --config=bunfig.int.toml --timeout 120000 packages/app/tests/integration/onboarding-e2e.visual.test.ts 2>&1 | grep -aE '^STEPS|^  [a-zA-Z0-9]+ n=|^  [0-9]+ |^\(pass\)|^\(fail\)|^ *[0-9]+ (pass|fail)|Ran |error:'
