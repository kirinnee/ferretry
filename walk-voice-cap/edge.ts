/** THROWAWAY. An update while ferrets hold more than the new hard edge. `old` = the build before (its own code writes its own edges), `new` = this one. */
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bunSpawn } from '../packages/core/kernel/host/adapters/process.ts';
import { CgroupFleetMemory, hostCgroupFacts, SpawnCgroupCommands } from '../packages/plugins/terminals/daemon/adapters/cgroups/index.ts';
import { CgroupLaunchPlanner, EnforcementRuntime, probeEnforcement } from '../packages/plugins/terminals/daemon/lib/cgroups/index.ts';

const G = 2 ** 30, mode = process.env.WALK_PART ?? 'new', PIDS = '/tmp/edge-pids.txt';
const say = (what: string, more: unknown = ''): void => console.log(`EDGE ${mode} ${what}`, typeof more === 'string' ? more : JSON.stringify(more));
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const managers = { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? '', DBUS_SESSION_BUS_ADDRESS: `unix:path=${process.env.XDG_RUNTIME_DIR}/bus` };
const spawn = bunSpawn({ PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' }, undefined, {}, {}, managers);
const facts = await hostCgroupFacts();
const commands = new SpawnCgroupCommands(spawn, (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
const seen = { execute: async (argv: readonly string[]) => { const r = await commands.execute(argv); if (argv.includes('set-property') && argv.some(a => a.endsWith('_fleet.slice'))) say('writes', argv.filter(a => a.startsWith('Memory')).join(' ') + ` rc=${r.code}`); return r; } };
const enforcement = new EnforcementRuntime(async () => await probeEnforcement(facts, commands), () => Date.now());
say('enforcement', await enforcement.refresh());
const FLEET = join('/sys/fs/cgroup', (facts.ownCgroup ?? '').split('/').slice(0, 4).join('/'), 'ferretry_fleet.slice');
const fleet = new CgroupFleetMemory(facts);
let n = 0;
const planner = new CgroupLaunchPlanner({ limits: async () => ({}), host: facts, commands: seen, sessions: { facts: async () => ({}) }, enforcement, nonce: () => `${mode}${process.pid}x${(n += 1)}`, warn: (m: string) => say('warn', m), ...(mode === 'new' ? { fleetUse: async () => await (fleet as unknown as { use(): Promise<unknown> }).use() } : {}), managerEnvironment: () => managers } as never);
const read = async (name: string): Promise<string> => (await readFile(join(FLEET, name), 'utf8').catch(() => '-')).trim();
const gb = (text: string): string => (/^\d+$/.test(text) ? `${(Number(text) / G).toFixed(2)}G` : text);
const alive = async (): Promise<string> => (await readFile(PIDS, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => { const [name, pid] = line.split(' '); try { process.kill(Number(pid), 0); return `${name}:lives`; } catch { return `${name}:GONE`; } }).join(' ');
const picture = async (what: string): Promise<void> => say(`-- ${what}`, { holds: gb(await read('memory.current')), soft: gb(await read('memory.high')), hard: gb(await read('memory.max')), kills: /^oom_kill (\d+)$/m.exec(await read('memory.events'))?.[1], ferrets: await alive() });
const ferret = async (name: string, line: string): Promise<void> => {
  const argv = await planner.command(name, ['bash', '-c', line]);
  const child = Bun.spawn(['setsid', ...argv], { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...managers }, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
  child.unref();
  await appendFile(PIDS, `${name} ${child.pid}\n`);
};
/** Holds just this much of its own, a piece at a time. */
const holds = (mb: number, seconds: number): string => `exec perl -e 'my @a; push @a, chr(65 + $_ % 20) x 1048576 for 1..${mb}; sleep ${seconds}'`;
const total = facts.memoryCeilingBytes / G;
if (mode === 'old') {
  // Five ferrets that hold two thirds of the computer: above the new hard edge, below the old one.
  const each = Math.floor((total * 1024 * 0.68) / 5);
  await ferret('one', holds(each, 90));
  await sleep(500);
  // The soft edge would only make them slow to fill; it is put back as the old build wrote it.
  const soft = await read('memory.high');
  await commands.execute(['systemctl', '--user', 'set-property', '--runtime', 'ferretry_fleet.slice', 'MemoryHigh=infinity']);
  for (const name of ['two', 'three']) await ferret(name, holds(each, 90));
  await commands.execute(['systemctl', '--user', 'set-property', '--runtime', 'ferretry_fleet.slice', 'MemoryHigh=infinity']);
  for (const name of ['four', 'five']) await ferret(name, holds(each, 600));
  await commands.execute(['systemctl', '--user', 'set-property', '--runtime', 'ferretry_fleet.slice', 'MemoryHigh=infinity']);
  await sleep(12_000);
  await commands.execute(['systemctl', '--user', 'set-property', '--runtime', 'ferretry_fleet.slice', `MemoryHigh=${soft}`]);
  await sleep(2_000);
  await picture('five ferrets of the old build, as they run before the update');
} else {
  await picture('the new build has started, nothing asked yet');
  const began = Date.now();
  await ferret('first', 'exec sleep 600');
  say('the first start of the new build took', `${Date.now() - began} ms`);
  await sleep(3_000);
  await picture('after the first start');
  say('voice asks for its place', await planner.voice().then(p => p.kind, (e: Error) => e.message));
  await ferret('second', 'exec sleep 600');
  await sleep(3_000);
  await picture('after voice and a second start');
  for (let i = 0; i < 40 && Number(await read('memory.current')) / G > total * 0.5; i += 1) await sleep(3_000);
  await picture('three of the old ones are done');
  await ferret('third', 'exec sleep 600');
  await sleep(2_000);
  await picture('the next start writes the new edge');
}
process.exit(0);
