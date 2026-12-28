#!/usr/bin/env bash
cp bun.lock /tmp/lock.$$; bun install --frozen-lockfile >/tmp/bi.$$ 2>&1; echo "UNITINSTALL=$?"; tail -5 /tmp/bi.$$
bun install --lockfile-only >/tmp/bl.$$ 2>&1; diff /tmp/lock.$$ bun.lock | head -40; echo LOCKDIFFDONE
rg -n '"gen|"generate|registries' package.json Taskfile.yaml | head -5
./node_modules/.bin/biome check --write packages/plugins packages/core/kernel packages/cli/src scripts/validate >/tmp/kb.$$ 2>&1; echo BIOME=$?; tail -30 /tmp/kb.$$
echo PATCH; git diff -- packages scripts ; echo ENDPATCH
./scripts/validate/typecheck.sh >/tmp/ku.$$ 2>&1; echo TSC=$?; grep -E 'error|Error' /tmp/ku.$$ | cut -c1-330 | head -80
