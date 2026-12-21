import { afterEach, expect, test } from 'bun:test';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepProbeHomes, verifyIsolatedDaemon } from '../../../src/adapters/update/isolated-probe.ts';
import { buildUpdateMachine } from '../../../src/adapters/update/machine.ts';
import { capturedIo } from '../../unit/fakes.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(
  behavior: 'healthy' | 'version-only' | 'wrong' | 'no-record' | 'ignore-term' | 'slow-stop' | 'signal-exit',
) {
  const root = await mkdtemp(join(tmpdir(), 'fy-probe-test-'));
  roots.push(root);
  const home = join(root, 'owner');
  await mkdir(home);
  await writeFile(join(home, 'sentinel'), 'owner files');
  const seen = join(root, 'seen.json');
  const path = join(root, 'fyd');
  const portProbe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const ownerPort = portProbe.port;
  await portProbe.stop(true);
  await writeFile(
    path,
    `#!${process.execPath}
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exitWithParent, stopOnSignal } from ${JSON.stringify(join(import.meta.dir, '../../../../core/kernel/host/stop-signals.ts'))};
if (process.argv.includes('--version')) { console.log('1.3.0'); process.exit(0); }
exitWithParent(process.env);
await writeFile(${JSON.stringify(seen)}, JSON.stringify({ env: process.env, argv: process.argv, pid: process.pid, ppid: process.ppid }));
if (${JSON.stringify(behavior)} === 'version-only') process.exit(1);
const home = process.env.FY_HOME;
await mkdir(join(home, 'run'), { recursive: true });
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ protocol: 1, version: ${JSON.stringify(behavior === 'wrong' ? '1.2.3' : '1.3.0')}, pid: process.pid }) });
if (${JSON.stringify(behavior)} !== 'no-record') await writeFile(join(home, 'run/daemon.json'), JSON.stringify({ format: 1, socket: join(home, 'run/fyd.sock'), host: '127.0.0.1', port: server.port, pid: process.pid, version: '1.3.0' }));
if (${JSON.stringify(behavior)} !== 'signal-exit') void stopOnSignal(async () => {
  if (['ignore-term', 'slow-stop'].includes(${JSON.stringify(behavior)})) await new Promise(() => {});
}, {
  once: (signal, fn) => void process.once(signal, fn),
  on: (signal, fn) => void process.on(signal, fn),
  exit: code => process.exit(code),
  after: (ms, fn) => void setTimeout(fn, ms).unref(),
}, ${behavior === 'slow-stop' ? '6_000' : '100'}).then(() => process.exit(0));
`,
    { mode: 0o755 },
  );
  const machine = buildUpdateMachine(
    {
      environment: {
        FY_HOME: home,
        FY_URL: 'http://owner.invalid',
        FY_PORT: String(ownerPort),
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

for (const behavior of ['healthy', 'ignore-term', 'version-only', 'wrong', 'no-record', 'signal-exit'] as const) {
  test(`a stopped installation's real probe: ${behavior}`, async () => {
    const h = await fixture(behavior);
    const probe = h.lifecycle.verifyIsolated(h.path, '1.3.0', 1_000);
    if (behavior === 'healthy' || behavior === 'ignore-term' || behavior === 'signal-exit') await probe;
    else await expect(probe).rejects.toThrow('isolated daemon did not serve 1.3.0');
    const seen = JSON.parse(await readFile(h.seen, 'utf8'));
    expect(seen.env.FY_HOME).not.toBe(h.home);
    expect(seen.env.HOME).not.toBe(h.root);
    expect(seen.env.FY_UPDATE_CHECK).toBe('off');
    expect(seen.env.FY_RELAY_DIRECTORY_ORIGIN).toBe('off');
    expect(seen.env.FY_MODEL_CATALOG).toBe('off');
    // The probe is this updater's own child (no supervisor between), and is told whose child it must stay.
    expect(seen.ppid).toBe(process.pid);
    expect(seen.env.FY_EXIT_WITH_PARENT).toBe(String(process.pid));
    expect(seen.env.FY_URL).toBeUndefined();
    expect(seen.env.FY_PORT).toBe('0');
    expect(seen.env.FY_SESSION_TOKEN).toBeUndefined();
    expect(seen.argv.slice(-2)).toEqual(['--host', '127.0.0.1']);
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

/** A probe home with a marker naming who uses it (a missing `marker` writes none; a string is written as it is). */
async function probeHome(
  parent: string,
  name: string,
  marker?: { updater: number; probe: number | null } | string,
): Promise<string> {
  const path = join(parent, name);
  await mkdir(path);
  await writeFile(join(path, 'state-file'), 'x');
  if (marker !== undefined)
    await writeFile(join(path, 'probe.json'), typeof marker === 'string' ? marker : JSON.stringify(marker));
  return path;
}

const ago = async (path: string, ms: number): Promise<void> => {
  const when = new Date(Date.now() - ms);
  await utimes(path, when, when);
};

test('the next update sweeps only a probe home whose marker proves the updater AND the probe gone, and nothing else', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fy-probe-sweep-'));
  roots.push(dir);
  const gone = await deadPid();
  // A probe still running after its updater went (it ends itself a moment later): the home is still in use.
  const straggler = Bun.spawn(['sleep', '30']);
  try {
    await probeHome(dir, 'fy-update-probe-both-gone', { updater: gone, probe: gone });
    await probeHome(dir, 'fy-update-probe-live-probe', { updater: gone, probe: straggler.pid });
    await probeHome(dir, 'fy-update-probe-live-updater', { updater: process.pid, probe: gone });
    await probeHome(dir, 'fy-update-probe-unrecorded-new', { updater: gone, probe: null });
    await probeHome(dir, 'fy-update-probe-unrecorded-old', { updater: gone, probe: null });
    await probeHome(dir, 'fy-update-probe-starting', { updater: process.pid, probe: null });
    await probeHome(dir, 'fy-update-probe-no-marker-new');
    await probeHome(dir, 'fy-update-probe-no-marker-old');
    await probeHome(dir, 'fy-update-probe-garbage', 'not json');
    await probeHome(dir, 'fy-update-probe-odd-shape', JSON.stringify({ updater: 'x', probe: 1 }));
    await probeHome(dir, 'fy-update-probe-unreadable', { updater: gone, probe: gone });
    await probeHome(dir, 'kept-other', { updater: gone, probe: gone });
    for (const name of [
      'fy-update-probe-live-probe',
      'fy-update-probe-unrecorded-old',
      'fy-update-probe-no-marker-old',
      'fy-update-probe-garbage',
      'fy-update-probe-unreadable',
      'kept-other',
    ])
      await ago(join(dir, name), 3_600_000);
    // A marker that exists but cannot be read is not an absent one: the home stays, however old.
    await chmod(join(dir, 'fy-update-probe-unreadable', 'probe.json'), 0o000);
    await writeFile(join(dir, 'fy-update-probe-a-file'), 'not a folder');
    // A name that points elsewhere is never followed: the target keeps every byte.
    const elsewhere = await mkdtemp(join(tmpdir(), 'fy-probe-elsewhere-'));
    roots.push(elsewhere);
    await writeFile(join(elsewhere, 'precious'), 'mine');
    await probeHome(elsewhere, 'inner', { updater: gone, probe: gone });
    await symlink(elsewhere, join(dir, 'fy-update-probe-link'));
    expect([...(await sweepProbeHomes(dir))].sort()).toEqual([
      'fy-update-probe-both-gone',
      'fy-update-probe-no-marker-old',
    ]);
    expect((await readdir(dir)).sort()).toEqual([
      'fy-update-probe-a-file',
      'fy-update-probe-garbage',
      'fy-update-probe-link',
      'fy-update-probe-live-probe',
      'fy-update-probe-live-updater',
      'fy-update-probe-no-marker-new',
      'fy-update-probe-odd-shape',
      'fy-update-probe-starting',
      'fy-update-probe-unreadable',
      'fy-update-probe-unrecorded-new',
      'fy-update-probe-unrecorded-old',
      'kept-other',
    ]);
    expect(await readFile(join(elsewhere, 'precious'), 'utf8')).toBe('mine');
    expect(await Bun.file(join(elsewhere, 'inner', 'state-file')).exists()).toBe(true);
    expect(await sweepProbeHomes(join(dir, 'not-there'))).toEqual([]);
  } finally {
    straggler.kill('SIGKILL');
    await straggler.exited;
    await chmod(join(dir, 'fy-update-probe-unreadable', 'probe.json'), 0o600);
  }
});

test('a probe home that cannot be removed now stays for the next update, and the rest of the sweep goes on', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fy-probe-sweep-'));
  roots.push(dir);
  const gone = await deadPid();
  await probeHome(dir, 'fy-update-probe-a-stuck', { updater: gone, probe: gone });
  await chmod(dir, 0o500);
  try {
    expect(await sweepProbeHomes(dir)).toEqual([]);
  } finally {
    await chmod(dir, 0o700);
  }
  expect(await readdir(dir)).toEqual(['fy-update-probe-a-stuck']);
  expect(await sweepProbeHomes(dir)).toEqual(['fy-update-probe-a-stuck']);
});

test("the probe's folder: made private and reused, and an occupied name (open folder, file, link) never stops an update or is touched", async () => {
  const name = `fy-update-probes-${String(process.getuid?.() ?? 'user')}`;
  const probe = async (base: string): Promise<void> => {
    const h = await fixture('healthy');
    await verifyIsolatedDaemon(h.path, '1.3.0', 5_000, process.env.PATH ?? '', base);
  };
  const freshFolders = async (base: string): Promise<string[]> => (await readdir(base)).filter(found => found !== name);
  const occupations: [string, (base: string) => Promise<void>][] = [
    ['a private unwritable folder', async base => await mkdir(join(base, name), { mode: 0o500 })],
    [
      'an open folder',
      async base => {
        await mkdir(join(base, name));
        await chmod(join(base, name), 0o777);
      },
    ],
    ['a file', async base => await writeFile(join(base, name), 'not a folder')],
    ['a dangling link', async base => await symlink(join(base, 'nowhere'), join(base, name))],
    ['a link to a folder', async base => await symlink(base, join(base, name))],
  ];
  for (const [what, occupy] of occupations) {
    const base = await mkdtemp(join(tmpdir(), 'fy-probe-base-'));
    roots.push(base);
    await occupy(base);
    const before = await lstat(join(base, name));
    await probe(base);
    // The occupant is exactly as it was, and the probe used a fresh private folder of its own.
    const after = await lstat(join(base, name));
    expect([what, after.mode, after.ino]).toEqual([what, before.mode, before.ino]);
    const fresh = await freshFolders(base);
    expect([what, fresh.length]).toEqual([what, 1]);
    expect((await stat(join(base, fresh[0] ?? ''))).mode & 0o777).toBe(0o700);
  }
  // A folder the updater made is private, reused, and swept in its own homes only.
  const own = await mkdtemp(join(tmpdir(), 'fy-probe-base-'));
  roots.push(own);
  await probe(own);
  expect((await stat(join(own, name))).mode & 0o777).toBe(0o700);
  const gone = await deadPid();
  const old = await probeHome(join(own, name), 'fy-update-probe-old', { updater: gone, probe: gone });
  await probe(own);
  await expect(stat(old)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readdir(own)).toEqual([name]);
  // A temporary folder that does not exist is a refusal that says so, not a hang.
  await expect(verifyIsolatedDaemon('/bin/true', '1', 100, '', join(own, 'missing'))).rejects.toThrow();
}, 60_000);

async function updaterOf(
  h: Awaited<ReturnType<typeof fixture>>,
  scratch: string,
  version: string,
): Promise<ReturnType<typeof Bun.spawn>> {
  return Bun.spawn(
    [
      process.execPath,
      '-e',
      `import { verifyIsolatedDaemon } from ${JSON.stringify(join(import.meta.dir, '../../../src/adapters/update/isolated-probe.ts'))};
       await verifyIsolatedDaemon(${JSON.stringify(h.path)}, ${JSON.stringify(version)}, 60_000, ${JSON.stringify(process.env.PATH ?? '')}, ${JSON.stringify(scratch)});`,
    ],
    { env: { ...process.env }, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
  );
}

test('a completed probe ends before the updater continues, without signalling a numeric PID', async () => {
  const h = await fixture('healthy');
  const scratch = join(h.root, 'tmp');
  await mkdir(scratch);
  const result = join(h.root, 'result.json');
  const release = join(h.root, 'release');
  const updater = Bun.spawn(
    [
      process.execPath,
      '-e',
      `import { verifyIsolatedDaemon } from ${JSON.stringify(join(import.meta.dir, '../../../src/adapters/update/isolated-probe.ts'))};
     import { writeFile } from 'node:fs/promises';
     const signals = [];
     const spawn = Bun.spawn;
     Bun.spawn = (...args) => {
       const child = spawn(...args);
       const kill = child.kill.bind(child);
       child.kill = signal => { signals.push(signal); return kill(signal); };
       return child;
     };
     const began = Date.now();
     await verifyIsolatedDaemon(${JSON.stringify(h.path)}, '1.3.0', 5_000, ${JSON.stringify(process.env.PATH ?? '')}, ${JSON.stringify(scratch)});
     await writeFile(${JSON.stringify(result)}, JSON.stringify({ signals, elapsedMs: Date.now() - began }));
     while (!(await Bun.file(${JSON.stringify(release)}).exists())) await Bun.sleep(25);`,
    ],
    { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
  );
  try {
    await until('the updater finished its probe', async () => await Bun.file(result).exists(), 20);
    const report = await Bun.file(result).json();
    expect(report.signals).toEqual([]);
    const seen = await Bun.file(h.seen).json();
    // The updater is still alive: this is the boundary before it may commit/restart the real daemon.
    expect(alive(updater.pid)).toBe(true);
    expect(alive(seen.pid)).toBe(false);
    expect(await Bun.file(join(seen.env.HOME, 'probe.json')).exists()).toBe(false);
    console.info(
      `probe completion while updater alive: ${String(report.elapsedMs)} ms, ${String(report.signals.length)} outgoing signals`,
    );
  } finally {
    await writeFile(release, 'exit');
    await updater.exited;
  }
}, 60_000);

test('a probe that outlasts the stop budget fails the update with a retry sentence and keeps its live home', async () => {
  const h = await fixture('slow-stop');
  const scratch = join(h.root, 'tmp');
  await mkdir(scratch);
  await expect(verifyIsolatedDaemon(h.path, '1.3.0', 5_000, process.env.PATH ?? '', scratch)).rejects.toThrow(
    'Let the probe exit, then retry the update',
  );
  const seen = await Bun.file(h.seen).json();
  try {
    expect(alive(seen.pid)).toBe(true);
    expect(await Bun.file(join(seen.env.HOME, 'probe.json')).exists()).toBe(true);
    expect(await sweepProbeHomes(join(seen.env.HOME, '..'))).toEqual([]);
  } finally {
    await until('the bounded kernel stop ended the slow probe', () => !alive(seen.pid), 20);
  }
  // This test's updater is still alive, so even after the probe ends the marker conservatively keeps the home.
  expect(await Bun.file(join(seen.env.HOME, 'probe.json')).exists()).toBe(true);
  expect(await sweepProbeHomes(join(seen.env.HOME, '..'))).toEqual([]);
}, 60_000);

test('an updater killed during the probe: the probe ends with its parent, and its home is swept by the next update, not before', async () => {
  const h = await fixture('no-record');
  const scratch = join(h.root, 'tmp');
  await mkdir(scratch);
  const updater = await updaterOf(h, scratch, '1.3.0');
  await until('the probe daemon started', async () => await Bun.file(h.seen).exists(), 20);
  const probe = JSON.parse(await readFile(h.seen, 'utf8')).pid as number;
  expect(alive(probe)).toBe(true);
  updater.kill('SIGKILL');
  await updater.exited;
  await until('the probe daemon ended with its parent', () => !alive(probe), 20);
  const folder = join(scratch, (await readdir(scratch))[0] ?? '');
  const [home] = await readdir(folder);
  // Nobody removed the home: the updater could not, and the probe never removes anything. Both are gone now, so the sweep may.
  expect(home).toBeString();
  expect(await sweepProbeHomes(folder)).toEqual([home as string]);
  expect(await readdir(folder)).toEqual([]);
}, 60_000);

test('an updater whose probe is still running keeps its home out of the sweep, even when it is old', async () => {
  const h = await fixture('no-record');
  const scratch = join(h.root, 'tmp');
  await mkdir(scratch);
  const updater = await updaterOf(h, scratch, '1.3.0');
  try {
    await until('the probe daemon started', async () => await Bun.file(h.seen).exists(), 20);
    const folder = join(scratch, (await readdir(scratch))[0] ?? '');
    const [home] = await readdir(folder);
    await until(
      'the marker names the probe',
      async () => (await readFile(join(folder, home ?? '', 'probe.json'), 'utf8')).includes('"probe":'),
      10,
    );
    await ago(join(folder, home ?? ''), 3_600_000);
    expect(await sweepProbeHomes(folder)).toEqual([]);
    expect(await readdir(folder)).toEqual([home as string]);
  } finally {
    updater.kill('SIGKILL');
    await updater.exited;
  }
  const probe = JSON.parse(await readFile(h.seen, 'utf8')).pid as number;
  await until('the probe daemon ended with its parent', () => !alive(probe), 20);
}, 60_000);
