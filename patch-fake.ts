import { readFileSync, writeFileSync } from 'node:fs';
// the stand-in's pane shows the harness's own working line (spinner + interrupt hint) while the rig's flag file exists
const f = 'packages/app/tests/realworld/bad-network/fake-claude.sh';
let s = readFileSync(f, 'utf8');
const a = "  printf 'working\\n> '\n";
if (!s.includes(a)) throw new Error('fake-claude marker missing');
s = s.replace(a, `  if [ -e "\${config}/rig-working" ] && [ ! -e "\${config}/rig-spin" ]; then
    : >"\${config}/rig-spin"
    ( while [ -e "\${config}/rig-working" ]; do printf '✻ Pondering… (%ss · esc to interrupt)\\n' "\${SECONDS}"; sleep 1; done; rm -f "\${config}/rig-spin"; printf '\\033[2J\\033[H> ' ) &
  fi
${a}`);
writeFileSync(f, s);
console.log('fake-claude working flag patched');
