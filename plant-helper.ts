// Adds a helper ferret (child of the talking ferret) to the world's seed, for the Helpers-tab way.
import { readFileSync, writeFileSync } from 'node:fs';
const f = 'packages/app/tests/realworld/bad-network/talk.ts';
let s = readFileSync(f, 'utf8');
const marker = "  await put('state/ferrets/tokens.json'";
if (!s.includes(marker)) throw new Error('marker missing');
s = s.replace(
  marker,
  `  await put(
    'state/ferrets/mwbn0004-5e55c4ee/ferret.json',
    \`\${JSON.stringify({ format: 1, id: 'mwbn0004-5e55c4ee', name: 'Hal', role: 'helper', mode: 'auto', parent: TALK_FERRET, harness: 'claude-code', runner: 'tmux', runtime: 'claude-default', folder: work, state: 'stopped', createdAt: AT, stateAt: AT })}\\n\`,
  );
${marker}`,
);
writeFileSync(f, s);
console.log('helper planted');
// The planted ferrets must be interactive: an auto ferret's start asks the harness a question the stand-in does not answer.
const seed = 'packages/app/tests/realworld/bad-network/seed.ts';
let t = readFileSync(seed, 'utf8');
t = t.replace("    role: 'lead',\n    harness: 'claude-code',", "    role: 'lead',\n    mode: 'interactive',\n    harness: 'claude-code',");
t = t.replace("    folder: workFolder,", "    folder: '/tmp/fy-rig-lead-work',");
writeFileSync(seed, t);
import { mkdirSync } from 'node:fs';
mkdirSync('/tmp/fy-rig-lead-work', { recursive: true });
let u = readFileSync(f, 'utf8');
u = u.replace("role: 'helper', mode: 'auto'", "role: 'helper', mode: 'interactive'");
writeFileSync(f, u);
console.log('interactive planted');
// A runtime whose profile has no layer is unavailable ("This profile has no layers yet"), so a ferret cannot be started from the page: give it one.
let w = readFileSync(f, 'utf8');
const old = "await put('config/profiles/plain.yaml', 'contents: []\\n');";
if (!w.includes(old)) throw new Error('profile line missing');
w = w.replace(old, "await put('config/profiles/plain.yaml', 'contents:\\n  - modelSets/rig\\n');\n  await put('config/model-sets/rig.yaml', 'models:\\n  - claude-opus-5-5\\ndefault: claude-opus-5-5\\n');");
writeFileSync(f, w);
console.log('profile layer planted');
