# usage: bash scratch-measure/file.sh <test file> [runs]
f=$1
n=${2:-2}
echo "HOST $(hostname) nproc=$(nproc)"
for i in $(seq 1 $n); do
  echo "=== $f run $i load-before $(cat /proc/loadavg | cut -d' ' -f1-3)"
  /usr/bin/time -v bun test --config=bunfig.int.toml --timeout 120000 $f >/tmp/psr-run.$$ 2>/tmp/psr-err.$$
  grep -aE "^\((pass|fail)\)|^ *[0-9]+ (pass|fail)|^Ran |error:" /tmp/psr-run.$$ | cut -c1-200
  grep -aE "^\((pass|fail)\)|^Ran |error:" /tmp/psr-err.$$ | cut -c1-200
  grep -aE "Maximum resident|Elapsed \(wall" /tmp/psr-err.$$
done
