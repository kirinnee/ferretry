import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepProbeHomes } from '../../../src/adapters/update/isolated-probe.ts';
import { buildUpdateMachine } from '../../../src/adapters/update/machine.ts';
import { capturedIo } from '../../unit/fakes.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(behavior: 'healthy' | 'version-only' | 'wrong' | 'no-record' | 'ignore-term') {
  const root = await mkdtemp(join(tmpdir(), 'fy-probe-test-'));
  roots.push(root);
  const home = join(root, 'owner');
  await mkdir(home);
  await writeFile(join(home, 'sentinel'), 'owner files');
  const seen = join(root, 'seen.json');
  const path = join(root, 'fyd');
  await writeFile(
    path,
    `#!${process.execPath}
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
if (process.argv.includes('--version')) { console.log('1.3.0'); process.exit(0); }
await writeFile(${JSON.stringify(seen)}, JSON.stringify({ env: process.env, argv: process.argv, pid: process.pid }));
if (${JSON.stringify(behavior)} === 'version-only') process.exit(1);
const home = process.env.FY_HOME;
await mkdir(join(home, 'run'), { recursive: true });
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ protocol: 1, version: ${JSON.stringify(behavior === 'wrong' ? '1.2.3' : '1.3.0')}, pid: process.pid }) });
if (${JSON.stringify(behavior)} !== 'no-record') await writeFile(join(home, 'run/daemon.json'), JSON.stringify({ format: 1, socket: join(home, 'run/fyd.sock'), host: '127.0.0.1', port: server.port, pid: process.pid, version: '1.3.0' }));
process.on('SIGTERM', () => { if (${JSON.stringify(behavior)} !== 'ignore-term') process.exit(0); });
`,
    { mode: 0o755 },
  );
  const machine = buildUpdateMachine(
    {
      environment: {
        FY_HOME: home,
        FY_URL: 'http://owner.invalid',
        FY_PORT: '0',
        FY_SESSION_TOKEN: 'must-not-inherit',
        PATH: process.env.PATH ?? '',
      },
      userHome: root,
      home,
      product: 'ferretry',
      clientName: 'fy',
      daemonName: 'fyd',
      binaries: ['fy', 'fyd'],
      selfPath: join(root, 'fy'),
      io: capturedIo(),
    },
    { view: async () => undefined },
  );
  return { root, home, seen, path, lifecycle: machine.deps.lifecycle };
}

for (const behavior of ['healthy', 'ignore-term', 'version-only', 'wrong', 'no-record'] as const) {
  test(`a stopped installation's real probe: ${behavior}`, async () => {
    const h = await fixture(behavior);
    const probe = h.lifecycle.verifyIsolated(h.path, '1.3.0', 1_000);
    if (behavior === 'healthy' || behavior === 'ignore-term') await probe;
    else await expect(probe).rejects.toThrow('isolated daemon did not serve 1.3.0');
    const seen = JSON.parse(await readFile(h.seen, 'utf8'));
    expect(seen.env.FY_HOME).not.toBe(h.home);
    expect(seen.env.HOME).not.toBe(h.root);
    expect(seen.env.FY_UPDATE_CHECK).toBe('off');
    expect(seen.env.FY_RELAY_DIRECTORY_ORIGIN).toBe('off');
    expect(seen.env.FY_MODEL_CATALOG).toBe('off');
    expect(seen.env.FY_URL).toBeUndefined();
    expect(seen.env.FY_PORT).toBeUndefined();
    expect(seen.env.FY_SESSION_TOKEN).toBeUndefined();
    expect(seen.argv.slice(-4)).toEqual(['--host', '127.0.0.1', '--port', '0']);
    expect(await Bun.file(join(h.home, 'sentinel')).text()).toBe('owner files');
    expect(await Bun.file(join(h.home, 'run/daemon.json')).exists()).toBe(false);
    await expect(stat(seen.env.HOME)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(() => process.kill(seen.pid, 0)).toThrow();
  });
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(what: string, ready: () => Promise<boolean> | boolean, seconds: number): Promise<void> {
  for (let spin = 0; spin < seconds * 20; spin += 1) {
    if (await ready()) return;
    await Bun.sleep(50);
  }
  throw new Error(`never happened: ${what}`);
}

test('the next update sweeps the probe homes an update killed during its probe left behind, and nothing else', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fy-probe-sweep-'));
  roots.push(dir);
  for (const name of ['fy-update-probe-old', 'fy-update-probe-new', 'kept-other']) await mkdir(join(dir, name));
  const longAgo = new Date(Date.now() - 3_600_000);
  await utimes(join(dir, 'fy-update-probe-old'), longAgo, longAgo);
  await utimes(join(dir, 'kept-other'), longAgo, longAgo);
  expect(await sweepProbeHomes(dir)).toEqual(['fy-update-probe-old']);
  expect((await readdir(dir)).sort()).toEqual(['fy-update-probe-new', 'kept-other']);
  expect(await sweepProbeHomes(join(dir, 'not-there'))).toEqual([]);
});

test('an updater killed during the probe does not leave its probe daemon running or its temporary home behind', async () => {
  const h = await fixture('no-record');
  const scratch = join(h.root, 'tmp');
  await mkdir(scratch);
  const updater = Bun.spawn(
    [
      process.execPath,
      '-e',
      `import { verifyIsolatedDaemon } from ${JSON.stringify(join(import.meta.dir, '../../../src/adapters/update/isolated-probe.ts'))};
       await verifyIsolatedDaemon(${JSON.stringify(h.path)}, '1.3.0', 60_000, ${JSON.stringify(process.env.PATH ?? '')});`,
    ],
    { env: { ...process.env, TMPDIR: scratch }, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
  );
  await until('the probe daemon started', async () => await Bun.file(h.seen).exists(), 20);
  const probe = JSON.parse(await readFile(h.seen, 'utf8')).pid as number;
  expect(alive(probe)).toBe(true);
  updater.kill('SIGKILL');
  await updater.exited;
  await until('the guard stopped the probe daemon', () => !alive(probe), 20);
  await until('the guard removed the probe home', async () => (await readdir(scratch)).length === 0, 10);
}, 60_000);
