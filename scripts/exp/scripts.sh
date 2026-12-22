#!/usr/bin/env bash
# shellcheck disable=all
set -u
T=./scripts/test/swept.sh
t() {
  local n=$1
  shift
  local s=$(date +%s%N)
  "$@" >$OUT/$n.log 2>&1
  local rc=$?
  echo "[$n] $((($(date +%s%N) - s) / 1000 / 1000000)) s rc=$rc $(grep -aE '^ *[0-9]+ (pass|fail)' $OUT/$n.log | tr -s ' \n' ' ') load $(cut -d' ' -f1 /proc/loadavg)"
}
grep -v -e '^#' -e '^[[:space:]]*$' config/static-tests.txt | sort >$OUT/static
find scripts -path '*/node_modules' -prune -o -type f \( -name '*.test.*' -o -name '*_test.*' \) -print | sort | grep -vxF -f $OUT/static | grep -v scripts/exp >$OUT/files
echo "files $(wc -l <$OUT/files)"
t rg-before $T bun test ./scripts/validate/release-guards.test.ts
bun - <<'X'
import { readFileSync, writeFileSync } from 'node:fs';
const f='scripts/validate/release-guards.sh'; let s=readFileSync(f,'utf8');
s=s.replace(`json() { yq -o=json '.' "$1"; }`, `json_dir="$(mktemp -d)"
trap 'rm -rf "\${json_dir}"' EXIT
# Each workflow is converted once per run, not once per question (the gate asks about 140).
json() {
  local converted="\${json_dir}/\${1//\\//_}"
  [[ -f \${converted} ]] || { yq -o=json '.' "$1" >"\${converted}.part" && mv "\${converted}.part" "\${converted}"; } || return 1
  cat "\${converted}"
}`);
writeFileSync(f,s);
X
git diff scripts/validate/release-guards.sh
t rg-memo $T bun test ./scripts/validate/release-guards.test.ts
grep -aE '^\(fail\)|error:' $OUT/rg-memo.log | sort | uniq -c | head | cut -c1-200
t all-parallel12-noiso $T bun test --parallel=12 --no-isolate --timings=$OUT/t.json --update-timings $(sed 's|^|./|' $OUT/files)
grep -aE '^\(fail\)' $OUT/all-parallel12-noiso.log | sort | uniq -c | head -20 | cut -c1-200
jq -r '.files|to_entries|sort_by(-.value)|.[0:12][]|"\(.value) \(.key)"' $OUT/t.json
