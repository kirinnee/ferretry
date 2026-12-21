import { afterEach, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepProbeHomes, verifyIsolatedDaemon } from '../../../src/adapters/update/isolated-probe.ts';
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

/** A pid that held a process and no longer does: a child that ran and was reaped. */
async function deadPid(): Promise<number> {
  const done = Bun.spawn(['true']);
  await done.exited;
  return done.pid;
}

async function probeHome(parent: string, name: string, owner?: number): Promise<string> {
  const path = join(parent, name);
  await mkdir(path);
  await writeFile(join(path, 'state-file'), 'x');
  if (owner !== undefined) await writeFile(join(path, 'supervisor.pid'), `${String(owner)}\n`);
  return path;
}

test('the next update sweeps only probe homes it can prove are not in use, and nothing else', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fy-probe-sweep-'));
  roots.push(dir);
  const longAgo = new Date(Date.now() - 3_600_000);
  await probeHome(dir, 'fy-update-probe-dead', await deadPid());
  await probeHome(dir, 'fy-update-probe-live', process.pid);
  await probeHome(dir, 'fy-update-probe-garbage', Number.NaN);
  await probeHome(dir, 'fy-update-probe-starting');
  await probeHome(dir, 'fy-update-probe-crashed');
  await probeHome(dir, 'kept-other', await deadPid());
  for (const name of ['fy-update-probe-crashed', 'kept-other']) await utimes(join(dir, name), longAgo, longAgo);
  await writeFile(join(dir, 'fy-update-probe-a-file'), 'not a folder');
  // A name that points elsewhere is never followed: the target keeps every byte.
  const elsewhere = await mkdtemp(join(tmpdir(), 'fy-probe-elsewhere-'));
  roots.push(elsewhere);
  await writeFile(join(elsewhere, 'precious'), 'mine');
  await symlink(elsewhere, join(dir, 'fy-update-probe-link'));
  expect([...(await sweepProbeHomes(dir))].sort()).toEqual(['fy-update-probe-crashed', 'fy-update-probe-dead']);
  expect((await readdir(dir)).sort()).toEqual([
    'fy-update-probe-a-file',
    'fy-update-probe-garbage',
    'fy-update-probe-link',
    'fy-update-probe-live',
    'fy-update-probe-starting',
    'kept-other',
  ]);
  expect(await readFile(join(elsewhere, 'precious'), 'utf8')).toBe('mine');
  expect(await sweepProbeHomes(join(dir, 'not-there'))).toEqual([]);
});

test('the probe homes live in a private folder of the updater, and a folder that is not ours is neither used nor swept', async () => {
  const h = await fixture('healthy');
  const base = join(h.root, 'tmp');
  await mkdir(base);
  const name = `fy-update-probes-${String(process.getuid?.() ?? 'user')}`;
  // Another user's folder on that name (open to everyone): the probe uses a fresh private one and leaves it alone.
  await mkdir(join(base, name), { mode: 0o777 });
  const decoy = await probeHome(join(base, name), 'fy-update-probe-old', await deadPid());
  await verifyIsolatedDaemon(h.path, '1.3.0', 5_000, process.env.PATH ?? '', base);
  expect(await Bun.file(join(decoy, 'state-file')).exists()).toBe(true);
  expect((await stat(join(base, name))).mode & 0o777).not.toBe(0o700);
  const fresh = (await readdir(base)).filter(found => found !== name);
  expect(fresh).toHaveLength(1);
  expect(fresh[0]).toStartWith('fy-update-probes-');
  expect((await stat(join(base, fresh[0] ?? ''))).mode & 0o777).toBe(0o700);
  expect(await readdir(join(base, fresh[0] ?? ''))).toEqual([]);
  // The folder the updater makes itself is private, reused by the next probe, and its leftovers are swept there.
  const second = await fixture('healthy');
  const own = join(second.root, 'tmp');
  await mkdir(own);
  await verifyIsolatedDaemon(second.path, '1.3.0', 5_000, process.env.PATH ?? '', own);
  const [made] = await readdir(own);
  expect((await stat(join(own, made ?? ''))).mode & 0o777).toBe(0o700);
  const gone = await probeHome(join(own, made ?? ''), 'fy-update-probe-dead', await deadPid());
  await verifyIsolatedDaemon(second.path, '1.3.0', 5_000, process.env.PATH ?? '', own);
  await expect(stat(gone)).rejects.toMatchObject({ code: 'ENOENT' });
}, 60_000);

test("the probe daemon is its supervisor's own child, not the updater's, and the supervisor leads its own session", async () => {
  const h = await fixture('healthy');
  const scratch = join(h.root, 'tmp');
  await mkdir(scratch);
  const updater = Bun.spawn(
    [
      process.execPath,
      '-e',
      `import { verifyIsolatedDaemon } from ${JSON.stringify(join(import.meta.dir, '../../../src/adapters/update/isolated-probe.ts'))};
       await verifyIsolatedDaemon(${JSON.stringify(h.path)}, '9.9.9', 60_000, ${JSON.stringify(process.env.PATH ?? '')}, ${JSON.stringify(scratch)});`,
    ],
    { env: { ...process.env }, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
  );
  try {
    await until('the probe daemon started', async () => await Bun.file(h.seen).exists(), 20);
    const probe = JSON.parse(await readFile(h.seen, 'utf8')).pid as number;
    const parent = Number((await Bun.$`ps -o ppid= -p ${probe}`.text()).trim());
    expect(parent).not.toBe(updater.pid);
    expect(await Bun.$`ps -o args= -p ${parent}`.text()).toContain('fy-probe-supervisor');
    expect(Number((await Bun.$`ps -o sid= -p ${parent}`.text()).trim())).toBe(parent);
    expect(Number((await Bun.$`ps -o ppid= -p ${parent}`.text()).trim())).toBe(updater.pid);
  } finally {
    updater.kill('SIGKILL');
    await updater.exited;
  }
  const probe = JSON.parse(await readFile(h.seen, 'utf8')).pid as number;
  await until('the supervisor stopped the probe daemon', () => !alive(probe), 20);
}, 60_000);

test('an updater killed during the probe does not leave its probe daemon running or its temporary home behind', async () => {
  const h = await fixture('no-record');
  const scratch = join(h.root, 'tmp');
  await mkdir(scratch);
  const updater = Bun.spawn(
    [
      process.execPath,
      '-e',
      `import { verifyIsolatedDaemon } from ${JSON.stringify(join(import.meta.dir, '../../../src/adapters/update/isolated-probe.ts'))};
       await verifyIsolatedDaemon(${JSON.stringify(h.path)}, '1.3.0', 60_000, ${JSON.stringify(process.env.PATH ?? '')}, ${JSON.stringify(scratch)});`,
    ],
    { env: { ...process.env }, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
  );
  await until('the probe daemon started', async () => await Bun.file(h.seen).exists(), 20);
  const probe = JSON.parse(await readFile(h.seen, 'utf8')).pid as number;
  expect(alive(probe)).toBe(true);
  updater.kill('SIGKILL');
  await updater.exited;
  await until('the supervisor stopped the probe daemon', () => !alive(probe), 20);
  const [owned] = await readdir(scratch);
  await until(
    'the supervisor removed the probe home',
    async () => (await readdir(join(scratch, owned ?? ''))).length === 0,
    10,
  );
}, 60_000);

test('an updater killed during the probe of a daemon that ignores TERM still ends it, after the grace', async () => {
  const h = await fixture('ignore-term');
  const scratch = join(h.root, 'tmp');
  await mkdir(scratch);
  const updater = Bun.spawn(
    [
      process.execPath,
      '-e',
      `import { verifyIsolatedDaemon } from ${JSON.stringify(join(import.meta.dir, '../../../src/adapters/update/isolated-probe.ts'))};
       await verifyIsolatedDaemon(${JSON.stringify(h.path)}, '9.9.9', 60_000, ${JSON.stringify(process.env.PATH ?? '')}, ${JSON.stringify(scratch)});`,
    ],
    { env: { ...process.env }, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
  );
  await until('the probe daemon started', async () => await Bun.file(h.seen).exists(), 20);
  const probe = JSON.parse(await readFile(h.seen, 'utf8')).pid as number;
  updater.kill('SIGKILL');
  await updater.exited;
  await until('the supervisor killed the probe daemon', () => !alive(probe), 30);
}, 60_000);

test('a supervisor that will not stop is killed with its group, and the probe home goes anyway', async () => {
  const h = await fixture('no-record');
  const scratch = join(h.root, 'tmp');
  await mkdir(scratch);
  const probing = verifyIsolatedDaemon(h.path, '1.3.0', 4_000, process.env.PATH ?? '', scratch);
  const outcome = probing.then(
    () => undefined,
    (error: unknown) => error as Error,
  );
  await until('the probe daemon started', async () => await Bun.file(h.seen).exists(), 20);
  const probe = JSON.parse(await readFile(h.seen, 'utf8')).pid as number;
  const supervisor = Number((await Bun.$`ps -o ppid= -p ${probe}`.text()).trim());
  process.kill(supervisor, 'SIGSTOP');
  expect((await outcome)?.message).toContain('isolated daemon did not serve 1.3.0');
  // Killed with the group: gone as soon as its new parent reaps it.
  await until('the probe daemon and its supervisor are gone', () => !alive(probe) && !alive(supervisor), 10);
  const [owned] = await readdir(scratch);
  expect(await readdir(join(scratch, owned ?? ''))).toEqual([]);
}, 60_000);

test('a probe home that cannot be removed now stays for the next update, and the rest of the sweep goes on', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fy-probe-sweep-'));
  roots.push(dir);
  await probeHome(dir, 'fy-update-probe-a-stuck', await deadPid());
  await chmod(dir, 0o500);
  try {
    expect(await sweepProbeHomes(dir)).toEqual([]);
  } finally {
    await chmod(dir, 0o700);
  }
  expect(await readdir(dir)).toEqual(['fy-update-probe-a-stuck']);
  expect(await sweepProbeHomes(dir)).toEqual(['fy-update-probe-a-stuck']);
});
