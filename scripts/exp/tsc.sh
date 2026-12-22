#!/usr/bin/env bash
# shellcheck disable=all
set -u
P=$(
  echo tsconfig.json scripts/tsconfig.json scripts/gen/tsconfig.json
  find packages -path '*/node_modules' -prune -o -name tsconfig.json -print | sort
)
for t in migration/*/; do
  [ -f $t/tsconfig.json ] && {
    (cd $t && bun install --frozen-lockfile >/dev/null 2>&1)
    P="$P ${t}tsconfig.json"
  }
  [ -f ${t}fixtures/tsconfig.json ] && P="$P ${t}fixtures/tsconfig.json"
done
./scripts/local/gen.sh >/dev/null 2>&1
one() {
  local s=$(date +%s%N)
  ./node_modules/.bin/tsc --noEmit $2 -p $1 >$OUT/tsc.log 2>&1
  echo "$((($(date +%s%N) - s) / 1000000)) ms rc=$? files=$(./node_modules/.bin/tsc -p $1 --listFilesOnly | grep -vc node_modules) $1"
}
s=$(date +%s)
for p in $P; do one $p ""; done | sort -rn | head -40
echo "SERIAL total $(($(date +%s) - s)) s (includes listing)"
export C=$OUT/par
for n in 4 8; do
  s=$(date +%s)
  printf '%s\n' $P | xargs -P $n -I{} ./node_modules/.bin/tsc --noEmit -p {} >$OUT/par.log 2>&1
  echo "PARALLEL -P$n total $(($(date +%s) - s)) s rc=$? load $(cut -d' ' -f1 /proc/loadavg)"
done
# which files are checked more than once
for p in $P; do ./node_modules/.bin/tsc -p $p --listFilesOnly | grep -v node_modules; done | sort | uniq -c | awk '{n[$1>1]++; t+=$1} END{print "files checked once:",n[0]," more than once:",n[1]," total checks:",t}'
