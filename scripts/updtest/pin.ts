/**
 * pin.ts <tree> x — which MODEL does a Claude Code ferret get, WITHOUT sending a turn: `claude` is a wrapper that writes the NAMES and values
 * of the model variables and its arguments (never a key: ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY are hidden) and sleeps.
 * For each preset (deepseek, zai-glm, minimax, openrouter), with the preset's OWN address and an invented key:
 *   (2) the runtime derived from the login (no pin): what the pane's environment and arguments say
 *   (1) a runtime on a profile that PINS a model (the owner's names), if the machine lists one for this provider
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const tree = process.argv[2] ?? '';
const dump = join(process.env.UT_ROOT ?? '/tmp', 'envdump.txt');
const PRESETS: Record<string, { secret: string; pinned: string }> = {
  deepseek: { secret: 'DEEPSEEK_API_KEY', pinned: 'ferretry-claude-pinned-deepseek-flash-1m' },
  'zai-glm': { secret: 'ZAI_API_KEY', pinned: 'ferretry-claude-pinned-glm-5-3' },
  minimax: { secret: 'MINIMAX_API_KEY', pinned: 'ferretry-claude-pinned-MiniMax-M3-1-Flash-Preview-1m' },
  openrouter: { secret: 'OPENROUTER_API_KEY', pinned: 'ferretry-claude-pinned-anthropic-claude-sonnet-latest-1m' },
};
prepWorld();
mkdirSync(BIN, { recursive: true });
rmSync(join(BIN, 'claude'), { force: true });
writeFileSync(
  join(BIN, 'claude'),
  `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.353 (Claude Code)"; exit 0; fi
{
  echo "== launch in $(pwd)"
  echo "ARGS: $*"
  env | sort | grep -E '^(ANTHROPIC_|CLAUDE_CODE_|CLAUDE_CONFIG)' | sed -E 's/^(ANTHROPIC_(AUTH_TOKEN|API_KEY))=.*/\\1=<hidden>/'
} >> ${JSON.stringify(dump)}
sleep 600
`,
);
chmodSync(join(BIN, 'claude'), 0o755);
const up = await startDaemon('pin', tree);
if (!up.ready) { say(`DAEMON DID NOT START: ${up.log}`); process.exit(2); }
let seen = 0;
const newDump = (): string => {
  const all = existsSync(dump) ? readFileSync(dump, 'utf8').split('\n') : [];
  const part = all.slice(seen).join('\n');
  seen = all.length;
  return part.trim();
};
const profiles = (await call('GET', '/v1/runtimes/profiles')).json?.profiles as { name: string }[] | undefined;
say(`profiles on this machine: ${(profiles ?? []).map(p => p.name).join(', ')}`);
for (const [preset, info] of Object.entries(PRESETS)) {
  console.log(`\n######## preset ${preset} (the preset's OWN address, invented key)`);
  fy(tree, ['secret', 'set', info.secret], `sk-made-up-${crypto.randomUUID()}`);
  const id = `L-${preset}`;
  const r = fy(tree, ['login', 'add', preset, '--id', id, '--yes']);
  console.log(`login add ${preset} -> ${r.code} ${r.code === 0 ? '' : (r.out + ' ' + r.err).slice(0, 1200)}`);
  const runtimes = (await call('GET', '/v1/runtimes')).json?.runtimes as { name: string; credential: { id: string }; profile?: string; launch?: { available: boolean; reason?: string } }[] | undefined;
  const derived = (runtimes ?? []).filter(x => x.credential.id === id);
  console.log(`runtimes made for it: ${derived.map(x => `${x.name} (profile ${x.profile ?? '?'}, startable ${x.launch?.available})`).join('; ')}`);
  for (const rt of derived) {
    const s = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rt.name, mode: 'interactive' });
    console.log(`(2) DERIVED runtime ${rt.name}, start -> HTTP ${s.status} ${s.status >= 300 ? s.text.slice(0, 250) : ''}`);
    for (let i = 0; i < 20 && newDump() === ''; i++) await sleep(500);
  }
  await sleep(1500);
  const first = newDump();
  if (first !== '') console.log(first);
  // (1) a runtime on the pinned profile
  const have = (profiles ?? []).some(p => p.name === info.pinned);
  const allNow = (await call('GET', '/v1/runtimes/profiles')).json?.profiles as { name: string }[] | undefined;
  const exists = have || (allNow ?? []).some(p => p.name === info.pinned);
  console.log(`(1) pinned profile ${info.pinned}: ${exists ? 'listed on this machine' : 'NOT listed on this machine'}`);
  const staged = await call('POST', '/v1/runtimes/proposals', { change: { kind: 'runtime.put', name: `pin-${preset}`, credential: id, profile: info.pinned, harness: 'claude-code', create: true } });
  const applied = staged.status === 200 ? await call('POST', `/v1/runtimes/proposals/${String(staged.json?.id)}/apply`, {}) : staged;
  console.log(`    runtime pin-${preset} on that profile: stage ${staged.status}, apply ${applied.status} ${applied.text.slice(0, 220)}`);
  const s = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: `pin-${preset}`, mode: 'interactive' });
  console.log(`    start -> HTTP ${s.status} ${s.status >= 300 ? s.text.slice(0, 300) : ''}`);
  for (let i = 0; i < 20 && newDump() === ''; i++) await sleep(500);
  await sleep(1500);
  const out = newDump();
  if (out !== '') console.log(out);
}
await stopDaemon('SIGTERM');
process.exit(0);
