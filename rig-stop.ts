/** Throwaway: a real fyd, killed by SIGKILL between the scratch file and the rename; then starts on both sides of ten minutes. */
import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testDaemon } from './packages/core/kernel/testing/test-daemon.ts';
const say = (...a: unknown[]) => console.log('RIG', ...a);
const fail = (why: string): never => { say('RED', why); process.exit(1); };
const root = await mkdtemp(join(tmpdir(), 'fy-hardstop-'));
const home = join(root, 'home');
await mkdir(join(home, 'config'), { recursive: true });
await mkdir(join(root, 'user'), { recursive: true });
await writeFile(join(home, 'home.json'), JSON.stringify({ format: 1, createdBy: 'rig', createdAt: '2026-11-13T00:00:00.000Z' }));
const launch = testDaemon(join(import.meta.dir, 'packages/core/kernel/host/fyd.ts'), [join(import.meta.dir, 'rig-clock.ts')]);
const start = async (shiftMs: number) => {
  const child = Bun.spawn({ cmd: [...launch.cmd], cwd: import.meta.dir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '', HOME: join(root, 'user'), TMPDIR: tmpdir(), LANG: 'C.UTF-8', FY_HOME: home, FY_MODEL_CATALOG: 'off', FY_LOCAL_MODELS: 'off', FY_RELAY_DIRECTORY_ORIGIN: 'off', FY_UPDATE_CHECK: 'off', FYD_BACKGROUND_DELAY_SECONDS: '3600', ...launch.env, FY_PORT: '0', RIG_SHIFT_MS: String(shiftMs) } });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) void (async () => { const d = new TextDecoder(); for await (const c of stream) log += d.decode(c, { stream: true }); })();
  const until = Date.now() + 90_000;
  while (!/\bfyd \S+ ready \(/u.test(log)) { if (child.exitCode !== null || Date.now() > until) fail(`not ready: ${log.slice(-900)}`); await Bun.sleep(100); }
  const { port } = JSON.parse(await readFile(join(home, 'run/daemon.json'), 'utf8')) as { port: number };
  const admin = (await readFile(join(home, 'state/gate/admin-token'), 'utf8')).trim();
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, json: (await r.json()) as any };
  };
  return { child, call, log: () => log, stop: async () => { child.kill('SIGTERM'); await child.exited; } };
};
const folder = join(home, 'state/usage');
const rate = (n: number, input: number) => ({ pricingKey: `operator:garden-${n}:2026-07`, modelId: `garden-${n}`, aliases: [], provider: 'openai', currency: 'USD', rates: { input, output: 2, cachedInput: 1, cacheWrite: null, cacheWrite5m: null, cacheWrite1h: null, reasoning: null, image: null, tool: null }, source: { kind: 'manual' }, validFrom: '2026-07-01T00:00:00.000Z', verifiedAt: '2026-07-01T00:00:00.000Z' });
const patch = async (d: Awaited<ReturnType<typeof start>>, input: number) => {
  const now = await d.call('GET', '/v1/usage/pricing');
  if (now.status !== 200) fail(`GET pricing ${now.status} ${JSON.stringify(now.json).slice(0, 300)}`);
  return await d.call('PATCH', '/v1/usage/pricing', { expectedCatalogFingerprint: now.json.catalogFingerprint, operations: Array.from({ length: 300 }, (_, n) => ({ op: 'upsert', rate: rate(n, input) })) });
};
const OURS = /^\.pricing\.json\.[0-9a-f]{16}\.tmp$/;
const digest = async () => createHash('sha256').update(await readFile(join(folder, 'pricing.json'))).digest('hex').slice(0, 16);

let daemon = await start(0);
const first = await patch(daemon, 1);
if (first.status !== 200) fail(`first patch ${first.status} ${JSON.stringify(first.json).slice(0, 400)}`);
let left: string | undefined; let before = ''; let tries = 0;
while (left === undefined && tries < 40) {
  tries += 1;
  before = await digest();
  const pid = daemon.child.pid;
  const eye = watch(folder, (_, name) => { if (typeof name === 'string' && OURS.test(name)) process.kill(pid, 'SIGKILL'); });
  const answer = await patch(daemon, 100 + tries).then(a => String(a.status), () => 'no answer');
  await Promise.race([daemon.child.exited, Bun.sleep(1500)]);
  eye.close();
  const found = (await readdir(folder)).filter(name => OURS.test(name));
  say('try', tries, 'answer', answer, 'exit', daemon.child.signalCode ?? daemon.child.exitCode, 'left', found.length, 'price file as before', (await digest()) === before);
  left = found[0];
  if (left === undefined && (daemon.child.signalCode !== null || daemon.child.exitCode !== null)) daemon = await start(0);
}
if (left === undefined) fail('no stop fell between the scratch file and the rename');
if (daemon.child.signalCode !== 'SIGKILL') fail('the daemon was not killed');
const stuck = left as string;
say('LEFT', stuck.length, 'letters,', (await lstat(join(folder, stuck))).size, 'bytes; price file', (await lstat(join(folder, 'pricing.json'))).size);
const kept = await digest();
JSON.parse(await readFile(join(folder, 'pricing.json'), 'utf8'));

// What a person might have put there, all as old as the leftover.
const theirs = ['.pricing.json.old.tmp', '.pricing.json.tmp', 'pricing.json.bak', '.my-notes.json.0011223344556677.tmp', '.pricing.json.001122334455667.tmp', '.pricing.json.00112233445566AA.tmp', 'notes.txt'];
for (const name of theirs) await writeFile(join(folder, name), `mine: ${name}`);
const link = '.pricing.json.8899aabbccddeeff.tmp';
await symlink(join(folder, 'notes.txt'), join(folder, link));
await mkdir(join(folder, '.pricing.json.ffeeddccbbaa9988.tmp'));
await writeFile(join(folder, '.pricing.json.ffeeddccbbaa9988.tmp', 'inside'), 'mine');
const listAll = async () => (await readdir(home, { recursive: true })).filter(n => /^(state|config)\//.test(n)).toSorted();
const check = async (label: string, gone: boolean) => {
  const names = await readdir(folder);
  const there = names.includes(stuck);
  const whole = (await digest()) === kept;
  const theirsWhole = (await Promise.all(theirs.map(async n => (await readFile(join(folder, n), 'utf8').catch(() => '')) === `mine: ${n}`))).every(Boolean) && (await readlink(join(folder, link)).catch(() => '')).endsWith('notes.txt') && (await readFile(join(folder, '.pricing.json.ffeeddccbbaa9988.tmp/inside'), 'utf8').catch(() => '')) === 'mine';
  say(label, 'leftover there', there, '| price file byte for byte', whole, '| a person’s nine whole', theirsWhole);
  if (there === gone || !whole || !theirsWhole) fail(label);
};
const EXPECT_GONE = process.env.RIG_EXPECT !== 'stays';
for (const [label, shift, gone] of [['START 9 MIN LATER', 9 * 60_000, false], ['START 11 MIN LATER', 11 * 60_000, EXPECT_GONE], ['ONE MORE START', 12 * 60_000, EXPECT_GONE]] as const) {
  const was = await listAll();
  const logFile = join(home, 'logs/fyd.log');
  const from = (await readFile(logFile, 'utf8')).length;
  const d = await start(shift);
  await check(label, gone);
  const prices = await d.call('GET', '/v1/usage/pricing');
  await d.stop();
  const lines = (await readFile(logFile, 'utf8')).slice(from).split('\n').filter(l => l.includes('what a hard stop left'));
  const line = lines.map(l => l.replaceAll(stuck, '<the leftover>')).join(' || ') || '(no such line)';
  if (EXPECT_GONE && lines.length !== (label === 'START 11 MIN LATER' ? 1 : 0)) fail(`${label}: log lines ${lines.length}`);
  const is = new Set(await listAll());
  say(label, 'log:', line.slice(0, 260), '| prices', prices.status, prices.json.catalog.length, '| gone from state and config:', JSON.stringify(was.filter(n => !is.has(n)).map(n => n.replace(stuck, '<the leftover>'))));
}
say('ALL RIGHT, tries', tries);
process.exit(0);
