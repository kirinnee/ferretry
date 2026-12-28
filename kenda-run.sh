#!/usr/bin/env bash
echo PATCH; echo ENDPATCH; uptime
t() { local n=$1; shift; timeout 2400 bun test "$@" >/tmp/k1.$$ 2>&1; echo "$n=$? load $(cut -d' ' -f1 /proc/loadavg)"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail|skip)' /tmp/k1.$$ | sort -u | head -20; }
t UNITCORE --config=bunfig.unit.toml packages/core packages/plugins/board
t UNITREST --config=bunfig.unit.toml packages/plugins/pulls packages/plugins/tidy packages/plugins/skills packages/plugins/git-accounts packages/plugins/logins packages/plugins/accounts packages/plugins/usage packages/plugins/tools packages/plugins/updates packages/plugins/search packages/plugins/packs packages/plugins/projects packages/plugins/remotes packages/plugins/devices packages/cli packages/relay packages/std
