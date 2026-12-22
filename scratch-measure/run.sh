echo "HOST $(hostname) nproc=$(nproc)"
for i in 1 2 3; do
  echo "=== RUN $i load-before $(cat /proc/loadavg)"
  bun test --config=bunfig.int.toml --timeout 120000 packages/app/tests/integration/project-setup-resume.visual.test.ts 2>&1 | grep -E 'TIMING|^\(pass\)|^\(fail\)|^ *[0-9]+ (pass|fail)|Ran |error'
  echo "=== RUN $i load-after $(cat /proc/loadavg)"
done
