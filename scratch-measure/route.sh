echo "HOST $(hostname) nproc=$(nproc) load $(cat /proc/loadavg)"
bun test --config=bunfig.int.toml --timeout 120000 packages/app/tests/integration/zz-psr-route.visual.test.ts 2>&1 | grep -E 'ROUTE|^\(pass\)|^\(fail\)|error|Ran '
