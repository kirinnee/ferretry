#!/usr/bin/env bash
# shellcheck disable=all
# Is the ledger of one `bun test --parallel` run as honest as today's one-process ledger? Take tests AWAY, so real gaps exist, and
# compare which lines each way calls unhit.
set -u
export FY_MODEL_CATALOG=off FY_LOCAL_MODELS=off FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off
one() { # tier scope name files... ; env FLAGS
  local tier=$1 name=$2
  shift 2
  mkdir -p $OUT/$name
  sed -e "s|^coverageDir = .*|coverageDir = \"$OUT/$name\"|" -e 's|^coverageReporter = .*|coverageReporter = ["lcov"]|' bunfig.$tier.toml >$OUT/$name/bunfig.toml
  local t=()
  [ $tier = int ] && t=(--timeout 120000)
  ./scripts/test/swept.sh bun test --config=$OUT/$name/bunfig.toml "${t[@]}" ${FLAGS:-} --coverage "$@" >$OUT/$name/log 2>&1
  echo "$name rc=$? $(grep -aE '^ *[0-9]+ (pass|fail)' $OUT/$name/log | tr -s ' \n' ' ')"
}
for spec in ${SPECS:-int:packages/plugins/pulls int:packages/plugins/projects int:packages/plugins/warden int:packages/core/vault unit:packages/plugins/board unit:packages/std unit:packages/plugins/pulls}; do
  tier=${spec%%:*}
  pkg=${spec#*:}
  dir=integration
  [ $tier = unit ] && dir=unit
  mapfile -t f < <(find $pkg -path '*/node_modules' -prune -o -type f -name '*.test.ts*' -path "*/tests/$dir/*" -print | grep -v visual | sort | awk 'NR%2==1')
  [ ${#f[@]} -gt 1 ] || continue
  n=$tier-$(basename $pkg)
  one $tier $n-serial "${f[@]}"
  FLAGS="--parallel=4 --no-isolate" one $tier $n-parallel "${f[@]}"
  bun -e '
const [a,b,scope]=process.argv.slice(1); const fs=require("fs");
const read=p=>{const m=new Map();let sf;for(const l of fs.readFileSync(p,"utf8").split("\n")){if(l.startsWith("SF:"))m.set(sf=l.slice(3),{hit:new Set(),miss:new Set()});else if(l.startsWith("DA:")){const [n,c]=l.slice(3).split(",").map(Number);(c>0?m.get(sf).hit:m.get(sf).miss).add(n)}}return m};
const A=read(a),B=read(b);let files=0,fullA=0,fullB=0,falseGreen=[],falseRed=[],same=0;
for(const [sf,x] of A){if(!sf.includes("/"+scope+"/")||sf.includes("/tests/"))continue;files++;const y=B.get(sf);const fa=x.miss.size===0,fb=!!y&&y.miss.size===0;fullA+=fa;fullB+=fb;if(!fa&&fb)falseGreen.push(sf+" serial missed "+x.miss.size);if(fa&&!fb)falseRed.push(sf+" parallel missed "+(y?y.miss.size:"file absent"));if(y&&[...x.miss].every(n=>y.miss.has(n))&&[...y.miss].every(n=>x.miss.has(n)))same++}
console.log(`  ${scope} files ${files}: 100% serial ${fullA}, parallel ${fullB}; identical unhit lines in ${same}; FALSE GREEN ${falseGreen.length}; false red ${falseRed.length}`);for(const l of [...falseGreen.map(x=>"  GREEN? "+x),...falseRed.map(x=>"  RED? "+x)].slice(0,8))console.log(l)' $OUT/$n-serial/lcov.info $OUT/$n-parallel/lcov.info $([ $tier = int ] && echo adapters || echo lib)
done
