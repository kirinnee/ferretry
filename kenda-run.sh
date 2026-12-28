#!/usr/bin/env bash
bun install --frozen-lockfile >/tmp/ki.$$ 2>&1; echo INSTALL=$?; tail -2 /tmp/ki.$$
bunx biome check --write --diagnostic-level=error packages/plugins/loops packages/plugins/rounds packages/plugins/board packages/plugins/conversation/app/transcript packages/plugins/conversation/tests/unit/app/transcript packages/plugins/projects/tests/unit packages/app/tests/realworld packages/cli/src packages/cli/tests packages/core/kernel/tests/integration/host packages/core/kernel/tests/unit/app/plugins packages/core/kernel/contract packages/core/kernel/plugin.ts scripts/gen/tests scripts/validate/contract-graph.ts 2>&1 | tail -20
git add -A packages docs scripts config nix; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
./scripts/validate/typecheck.sh >/tmp/ku.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/ku.$$ | cut -c1-400 | head -40
./scripts/validate/bun-deps-hash.sh >/tmp/kh.$$ 2>&1; echo HASH=$?; tail -2 /tmp/kh.$$
for k in knip.ts knip.production.ts; do timeout 900 bunx knip --config $k >/tmp/kk.$$ 2>&1; echo "KNIP=$? $k"; tail -25 /tmp/kk.$$ | cut -c1-200; done
bun scripts/gen/check.ts >/tmp/kc.$$ 2>&1; echo UNITCHECK=$?; grep '❌' /tmp/kc.$$ | cut -c1-600
t() { local n=$1; shift; timeout 2400 bun test "$@" >/tmp/k1.$$ 2>&1; echo "$n=$?"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail|skip)' /tmp/k1.$$ | sort -u | head -60; grep -B45 '^(fail)' /tmp/k1.$$ | grep -v '^(pass)' | cut -c1-260 | head -200; }
t UNITGEN scripts/gen/tests scripts/validate
t UNITCOV --config=bunfig.unit.toml --coverage packages/plugins/loops/tests/unit packages/plugins/board/tests/unit packages/plugins/conversation/tests/unit packages/plugins/projects/tests/unit packages/cli/tests/unit packages/core/kernel/tests/unit
cp coverage/unit/lcov.info /tmp/kl.$$
echo ==COV; for s in $(git diff --cached --name-only --diff-filter=AMR -- packages | grep -E '\.(ts|tsx)$' | grep -vE '/tests/|\.test\.'); do new=$(git diff --cached -U0 -M40 -- "$s" | awk '/^@@/{split($3,a,/[+,]/);n=a[2];next} /^\+[^+]/{print n; n++} /^\+$/{n++}' | tr '\n' ' '); awk -v s="$s" -v new="$new" 'BEGIN{c=split(new,x," ");for(i=1;i<=c;i++)w[x[i]]=1} /^SF:/{on=(index($0,s)>0);if(on)seen=1} on&&/^DA:/{split(substr($0,4),d,",");if(w[d[1]]&&d[2]==0)m=m" "d[1]} END{if(!seen)print "NOFILE "s;else if(m!="")print "MISS "s":"m}' /tmp/kl.$$; done; echo ==ENDCOV
t OTHER --config=bunfig.unit.toml packages/plugins/topics/tests/unit packages/plugins/git-accounts/tests/unit packages/plugins/agenda/tests/unit packages/plugins/warden/tests/unit packages/core/mailbox/tests/unit packages/app/tests/unit
