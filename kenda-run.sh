#!/usr/bin/env bash
nix build '.#packages.x86_64-linux.bunDeps' --no-link --rebuild >/tmp/kn.$$ 2>&1; echo "NIXDEPS=$?"; tail -5 /tmp/kn.$$; nix eval --json '.#packages.x86_64-linux.bunDeps' --apply 'drv: { digest = drv.installDigest; recorded = drv.recordedHash; }' 2>/dev/null; echo
nix path-info --json '.#packages.x86_64-linux.bunDeps' 2>/dev/null | head -c 600; echo
echo PATCH; echo ENDPATCH; git status --short | head -3
t() { local n=$1; shift; timeout 2400 bun test "$@" >/tmp/k1.$$ 2>&1; echo "$n=$?"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail|skip)' /tmp/k1.$$ | sort -u | head -60; grep -B45 '^(fail)' /tmp/k1.$$ | grep -v '^(pass)' | cut -c1-260 | head -200; }
t UNITGEN scripts/gen/tests scripts/validate
t UNITCOV --config=bunfig.unit.toml --coverage packages/plugins/loops/tests/unit packages/plugins/board/tests/unit packages/plugins/conversation/tests/unit packages/plugins/projects/tests/unit packages/cli/tests/unit packages/core/kernel/tests/unit
cp coverage/unit/lcov.info /tmp/kl.$$
echo ==COV; for s in $(git diff 9064d1d5291c53053368cb0b942507e0c2893a65 --name-only --diff-filter=AMR -- packages | grep -E '\.(ts|tsx)$' | grep -vE '/tests/|\.test\.'); do new=$(git diff 9064d1d5291c53053368cb0b942507e0c2893a65 -U0 -M40 -- "$s" | awk '/^@@/{split($3,a,/[+,]/);n=a[2];next} /^\+[^+]/{print n; n++} /^\+$/{n++}' | tr '\n' ' '); awk -v s="$s" -v new="$new" 'BEGIN{c=split(new,x," ");for(i=1;i<=c;i++)w[x[i]]=1} /^SF:/{on=(index($0,s)>0);if(on)seen=1} on&&/^DA:/{split(substr($0,4),d,",");if(w[d[1]]&&d[2]==0)m=m" "d[1]} END{if(!seen)print "NOFILE "s;else if(m!="")print "MISS "s":"m}' /tmp/kl.$$; done; echo ==ENDCOV
t OTHER --config=bunfig.unit.toml packages/plugins/topics/tests/unit packages/plugins/git-accounts/tests/unit packages/plugins/agenda/tests/unit packages/plugins/warden/tests/unit packages/core/mailbox/tests/unit packages/app/tests/unit
t INTL --timeout 120000 packages/plugins/loops/tests/integration packages/plugins/loops/tests/sit
t INTC --timeout 180000 packages/cli/tests/integration/board-steps-loops-off-real-daemon.test.ts packages/cli/tests/integration/board-steps-loops-real-daemon.test.ts packages/cli/tests/integration/new-home-work-real-daemon.test.ts packages/cli/tests/integration/loops-off-keeps-a-running-loop-real-daemon.test.ts
