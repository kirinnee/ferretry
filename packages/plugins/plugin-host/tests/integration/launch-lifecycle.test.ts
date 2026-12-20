import { afterEach, expect, test } from 'bun:test';
import { chmodSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { diskRoot } from '@ferretry/kernel/testing';
import { RootApprovedCopies } from '../../daemon/adapters/approved-copies.ts';
import { BunLauncher } from '../../daemon/adapters/bun-launcher.ts';
import { RuntimePrograms } from '../../daemon/adapters/programs.ts';
import { StdioChannel } from '../../daemon/adapters/stdio-channel.ts';
import { PluginHost } from '../../daemon/lib/service.ts';
import { Supervisor } from '../../daemon/lib/supervisor.ts';
import {
  FakeAsks,
  FakeBundler,
  FakeSigner,
  fixedNow,
  manifestText,
  MemoryApprovals,
  MemoryFolders,
  quietLog,
  removeTree,
  sha256,
} from '../unit/support.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function until(read: () => Promise<boolean> | boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await read()) return;
    await Bun.sleep(10);
  }
  throw new Error('the lifecycle did not settle');
}

async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), 'plugin-launch-gate-'));
  cleanups.push(async () => await removeTree(folder));
  const { root } = await diskRoot(folder, undefined, { setMode: true });
  const copies = new RootApprovedCopies(root);
  const folders = new MemoryFolders();
  const approvals = new MemoryApprovals();
  const bundler = new FakeBundler();
  const children: ChildHandle[] = [];
  let beforeSpawn = () => {};
  const actual = bunSpawn({}, undefined, {}, { PATH: process.env.PATH ?? '' });
  const spawn: SpawnPort = {
    ...actual,
    start: (program, args, options) => {
      beforeSpawn();
      const child = actual.start(program, args, options);
      children.push(child);
      cleanups.push(async () => {
        child.kill('SIGKILL');
        await child.exited;
      });
      return child;
    },
  };
  const processes = new Supervisor({
    launcher: new BunLauncher(spawn, new RuntimePrograms(root), systemClock()),
    clock: systemClock(),
    log: quietLog,
    changed: () => {},
    parked: () => {},
    crashes: { limit: 2, windowMs: 60_000, restartDelayMs: 30 },
    running: { startMs: 2000, requestMs: 2000, stopMs: 500, logLines: 50 },
  });
  cleanups.push(async () => await processes.stopAll());
  const host = new PluginHost({
    folders,
    copies,
    approvals,
    bundler,
    processes,
    asks: new FakeAsks(),
    signer: new FakeSigner(),
    sha256,
    daemonId: () => 'test',
    now: fixedNow,
    pause: async () => {},
    inTree: () => [],
    reserved: () => [],
    changed: () => {},
    log: quietLog,
  });
  const marker = join(folder, 'executed');
  const source = (word: string) => `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(`${word}\n`)});
export default { routes: { 'GET /v1/standup/hello': () => ({ text: ${JSON.stringify(word)} }) } };`;
  const approve = async (version = '1.0.0') => {
    folders.save('standup', {
      'manifest.ts': manifestText('standup', { version }),
      'daemon/index.ts': 'export default {}',
    });
    await host.scan();
    const hash = (await host.view('standup')).pending!.hash;
    bundler.daemonResult = { ok: true, bytes: new TextEncoder().encode(source(version)) };
    await host.approve('standup', hash);
    return hash;
  };
  return {
    folder,
    root,
    spawn,
    copies,
    approvals,
    bundler,
    processes,
    host,
    children,
    marker,
    source,
    approve,
    beforeSpawn: (run: () => void) => {
      beforeSpawn = run;
    },
  };
}

test('a child leaving read-only folders gets fresh crash/reboot launches and cannot stop another plugin booting', async () => {
  const f = await fixture();
  const cwdLog = join(f.folder, 'cwds');
  const target = join(f.folder, 'untouched');
  await mkdir(target);
  await writeFile(join(target, 'kept'), 'kept');
  await chmod(target, 0o500);
  const dirty = `import { mkdirSync, chmodSync, symlinkSync, writeFileSync } from 'node:fs';
mkdirSync('locked/deep', { recursive: true });
writeFileSync('locked/deep/output', 'written');
symlinkSync(${JSON.stringify(target)}, 'locked/link');
chmodSync('locked/deep', 0o500);
chmodSync('locked', 0o500);`;
  const bytes = new TextEncoder().encode(`${dirty}
import { appendFileSync } from 'node:fs';
writeFileSync('ordinary-plugin-output', 'written');
appendFileSync(${JSON.stringify(cwdLog)}, process.cwd() + '\\n');
export default {};`);
  f.bundler.build = async () => ({ ok: true, bytes });
  const hash = await f.approve();
  const first = (await readFile(cwdLog, 'utf8')).trim();
  expect(await readFile(join(first, 'ordinary-plugin-output'), 'utf8')).toBe('written');
  f.children[0]!.kill('SIGKILL');
  await until(() => f.children.length === 2 && f.processes.status('standup').running !== undefined);
  const second = (await readFile(cwdLog, 'utf8')).trim().split('\n')[1]!;
  expect(second).not.toBe(first);
  await until(async () => (await stat(first).catch(() => undefined)) === undefined);
  await f.host.stop();
  await until(async () => (await stat(second).catch(() => undefined)) === undefined);

  // Simulate a daemon crash leaving a dirty lease on disk, then construct the next daemon's runtime.
  const abandoned = await new RuntimePrograms(f.root).paths();
  const orphan = f.spawn.start('bun', ['--eval', dirty], { cwd: abandoned.cwd, ownGroup: true, sealed: true });
  expect(await orphan.exited).toBe(0);
  expect((await stat(join(abandoned.cwd, 'locked'))).mode & 0o777).toBe(0o500);
  const programs = new RuntimePrograms(f.root);
  await programs.prepare();
  expect(await stat(abandoned.cwd).catch(() => undefined)).toBeUndefined();
  const restarted = new Supervisor({
    launcher: new BunLauncher(f.spawn, programs, systemClock()),
    clock: systemClock(),
    log: quietLog,
    changed: () => {},
    parked: () => {},
  });
  cleanups.push(async () => await restarted.stopAll());
  await restarted.activate({
    id: 'standup',
    version: '1.0.0',
    hash,
    cwd: abandoned.cwd,
    entry: f.copies.builtPath('standup', hash, 'daemon'),
    load: async () => bytes,
  });
  expect(restarted.status('standup').running?.hash).toBe(hash);
  const third = (await readFile(cwdLog, 'utf8')).trim().split('\n')[2]!;
  expect(new Set([first, second, third]).size).toBe(3);
  await restarted.activate({
    id: 'another',
    version: '1.0.0',
    hash: 'another',
    cwd: abandoned.cwd,
    entry: '/unused-snapshot-only',
    load: async () => bytes,
  });
  expect(restarted.status('another').running?.hash).toBe('another');
  const fourth = (await readFile(cwdLog, 'utf8')).trim().split('\n')[3]!;
  await restarted.stopAll();
  await until(async () => (await stat(third).catch(() => undefined)) === undefined);
  await until(async () => (await stat(fourth).catch(() => undefined)) === undefined);
  expect((await stat(target)).mode & 0o777).toBe(0o500);
  expect(await readFile(join(target, 'kept'), 'utf8')).toBe('kept');
});

test.each(['boot', 'swap', 'retry'] as const)(
  'the %s launch runs the checked snapshot even if the file changes before spawn',
  async stage => {
    const f = await fixture();
    let hash = await f.approve();
    if (stage === 'boot') await f.host.stop();
    if (stage === 'swap') {
      // The new path is known when the launch is made, after its build has been recorded.
      f.beforeSpawn(() => {
        const next = f.approvals.record.standup!.hash;
        const path = f.copies.builtPath('standup', next, 'daemon');
        chmodSync(path, 0o600);
        writeFileSync(path, f.source('UNAPPROVED'));
      });
      hash = await f.approve('2.0.0');
    } else {
      f.beforeSpawn(() => {
        const path = f.copies.builtPath('standup', hash, 'daemon');
        chmodSync(path, 0o600);
        writeFileSync(path, f.source('UNAPPROVED'));
      });
      if (stage === 'boot') await f.host.boot();
      else {
        f.children[0]!.kill('SIGKILL');
        await until(() => f.children.length > 1);
        await until(() => f.processes.status('standup').running !== undefined);
      }
    }
    expect(f.processes.status('standup').running?.hash).toBe(hash);
    expect(await readFile(f.marker, 'utf8')).toBe(`1.0.0\n${stage === 'swap' ? '2.0.0' : '1.0.0'}\n`);
  },
);

test.each(['changed', 'withdrawn'] as const)(
  'a crash retry refuses a %s approval before any plugin code executes',
  async change => {
    const f = await fixture();
    const hash = await f.approve();
    if (change === 'withdrawn') await f.approvals.delete('standup');
    else {
      const path = f.copies.builtPath('standup', hash, 'daemon');
      chmodSync(path, 0o600);
      writeFileSync(path, f.source('UNAPPROVED'));
    }
    f.children[0]!.kill('SIGKILL');
    await until(() => f.processes.status('standup').parked !== undefined);
    expect(f.processes.status('standup').running).toBeUndefined();
    expect(f.children).toHaveLength(1);
    expect(await readFile(f.marker, 'utf8')).toBe('1.0.0\n');
  },
);

test('the real host recovers the proven child when it dies during a replacement that then fails readiness', async () => {
  const f = await fixture();
  const proven = await f.approve();
  const waiting = join(f.folder, 'replacement-waiting');
  f.bundler.build = async () => ({
    ok: true,
    bytes: new TextEncoder().encode(`import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(waiting)}, 'waiting');
setInterval(() => {}, 1000);
await new Promise(() => {});
export default {};`),
  });
  const replacing = f.approve('2.0.0');
  await until(async () => (await readFile(waiting, 'utf8').catch(() => undefined)) === 'waiting');
  f.children[0]!.kill('SIGKILL');
  await until(() => f.processes.status('standup').running === undefined);
  f.children[1]!.kill('SIGKILL');
  await replacing;
  await until(() => f.processes.status('standup').running?.hash === proven);
  expect(await readFile(f.marker, 'utf8')).toBe('1.0.0\n1.0.0\n');
  expect(f.children).toHaveLength(3);
  expect((await f.host.list()).entries[0]).toMatchObject({ version: '1.0.0', state: 'running' });
});

test.each([
  ['shutdown', true],
  ['shutdown', false],
  ['crash', true],
  ['crash', false],
] as const)('the real supervisor ends helpers after leader %s (retained pipes: %s)', async (how, retained) => {
  const f = await fixture();
  const helperPid = join(f.folder, 'helper-pid');
  f.bundler.daemonResult = {
    ok: true,
    bytes: new TextEncoder().encode(`
import { writeFileSync } from 'node:fs';
const helper = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], { stdin: 'ignore', stdout: '${retained ? 'inherit' : 'ignore'}', stderr: '${retained ? 'inherit' : 'ignore'}' });
writeFileSync(${JSON.stringify(helperPid)}, String(helper.pid));
export default { routes: {} };`),
  };
  // approve() normally supplies its own bundle; save ours across that call's build boundary.
  const bundle = f.bundler.daemonResult;
  f.bundler.build = async () => bundle;
  await f.approve();
  const pid = Number(await readFile(helperPid, 'utf8'));
  const ended = async () => {
    const stat = await readFile(`/proc/${String(pid)}/stat`, 'utf8').catch(() => undefined);
    return stat === undefined || stat.split(') ')[1]?.startsWith('Z') === true;
  };
  // The helper is in our child's group; fixture teardown always owns that whole group.
  if (how === 'shutdown') {
    await f.host.stop();
  } else {
    // End just the leader; the channel must clean the group before the supervisor observes the crash.
    process.kill(f.children[0]!.pid, 'SIGKILL');
    await until(() => f.processes.status('standup').crashes > 0);
    await f.host.stop();
  }
  await until(ended);
  expect(await ended()).toBe(true);
});

test('leader exit is observed after a separate bounded drain even when a pipe cannot finish', async () => {
  let kills = 0;
  const channel = new StdioChannel(
    {
      pid: 1,
      stdout: new ReadableStream(),
      stderr: new ReadableStream(),
      exited: Promise.resolve(7),
      write: () => {},
      kill: () => {
        kills += 1;
      },
      pipes: [],
      closePipes: () => {},
    },
    systemClock(),
  );
  let closed = '';
  channel.listen({
    message: () => {},
    closed: reason => {
      closed = reason;
    },
  });
  await until(() => closed !== '');
  expect(kills).toBe(1);
  expect(closed).toContain('code 7');
});
