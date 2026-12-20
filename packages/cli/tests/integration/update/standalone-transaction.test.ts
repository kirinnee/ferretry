import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StandaloneRelease } from '../../../src/adapters/update/standalone-release.ts';
import { DaemonUpdater, type DaemonUpdateOptions } from '../../../src/lib/update/updater.ts';
import { NixProfileSwitch } from '../../../src/lib/update/profile-switch.ts';
import type { IStandaloneReleasePort, ILatestReleasePort } from '../../../src/lib/update/ports.ts';
import {
  FakeFacts,
  FakeHost,
  FakeLatest,
  FakeLifecycle,
  FakePackages,
  FakeReports,
  FakeUpdateView,
  USER_HOME,
} from '../../unit/update/fixtures.ts';
import { CapturedOutput, SteppingClock } from '../../unit/update/support.ts';

const names = ['fy', 'fyd', 'fyw', 'fyd-browser-worker'];
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'fy-update-transaction-'));
  dirs.push(directory);
  for (const name of names) {
    await writeFile(join(directory, name), `old ${name}`);
    await writeFile(join(directory, `${name}.new`), `new ${name}`);
  }
  return directory;
}
const adapter = (move = rename) =>
  new StandaloneRelease({
    clientName: 'fy',
    platform: 'linux',
    arch: 'x64',
    binaries: names.slice(0, 2),
    alongside: names.slice(2),
    keys: [],
    rename: move,
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
  });

/** The whole port over one adapter; `delivered` is the version the daemon reports once a swap has put the new set in place. */
const whole = (real: StandaloneRelease, host?: FakeHost, delivered = '1.3.0'): IStandaloneReleasePort => ({
  lock: dir => real.lock(dir),
  recover: dir => real.recover(dir),
  recoveryDaemon: dir => real.recoveryDaemon(dir),
  completeRecovery: dir => real.completeRecovery(dir),
  pending: dir => real.pending(dir),
  pendingState: dir => real.pendingState(dir),
  commit: dir => real.commit(dir),
  stage: async (_version, directory) => ({ directory, names }),
  swap: async (staged, daemon) => {
    await real.swap(staged, daemon);
    host?.versions.set(join(staged.directory, 'fyd'), delivered);
  },
  rollback: dir => real.rollback(dir),
});

async function command(
  directory: string,
  standalone: IStandaloneReleasePort | ((host: FakeHost) => IStandaloneReleasePort),
  options: DaemonUpdateOptions = { yes: true },
  state?: { host: FakeHost; lifecycle: FakeLifecycle; latest: ILatestReleasePort; homes?: string[] },
) {
  const daemonPath = join(directory, 'fyd');
  const host = state?.host ?? new FakeHost(daemonPath, '1.2.3', true);
  const lifecycle = state?.lifecycle ?? new FakeLifecycle(host, daemonPath);
  const out = new CapturedOutput();
  const common = {
    facts: new FakeFacts('standalone'),
    packages: new FakePackages(host, daemonPath),
    lifecycle,
    out,
    prompt: { ask: async () => 'n' },
    interactive: () => false,
    product: 'ferretry',
    clientName: 'fy',
    daemonName: 'fyd',
  };
  const updater = new DaemonUpdater({
    home: USER_HOME,
    lifecycleForHome: home => {
      state?.homes?.push(home);
      return lifecycle;
    },
    ...common,
    latest: state?.latest ?? new FakeLatest(),
    standalone: typeof standalone === 'function' ? standalone(host) : standalone,
    switcher: new NixProfileSwitch({ ...common, homeDirectory: USER_HOME }),
    reports: new FakeReports(),
    updateView: new FakeUpdateView([0]),
    clock: new SteppingClock(1_000),
  });
  await updater.update(options);
  return { out, host };
}

test('the updater refuses a damaged staged binary before changing any live executable', async () => {
  const directory = await fixture();
  await rm(join(directory, 'fyw.new'));
  await mkdir(join(directory, 'fyw.new'));
  const real = adapter();
  const { out } = await command(directory, {
    stage: async () => ({ directory, names }),
    swap: staged => real.swap(staged),
    rollback: dir => real.rollback(dir),
  });
  expect(out.exitCode).toBe(1);
  for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
});

test('an unreadable journal stops recovery before the updater plans a new activation', async () => {
  const directory = await fixture();
  await mkdir(join(directory, '.update-transaction.json'));
  const { out } = await command(directory, adapter());
  expect(out.exitCode).toBe(1);
  for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
});

test('an unreadable installed target refuses activation before replacing the other executables', async () => {
  const directory = await fixture();
  await rm(join(directory, 'fyw'));
  await symlink('fyw', join(directory, 'fyw'));
  const real = adapter();
  const { out } = await command(directory, {
    stage: async () => ({ directory, names }),
    swap: staged => real.swap(staged),
    rollback: dir => real.rollback(dir),
  });
  expect(out.exitCode).toBe(1);
  for (const name of names.filter(name => name !== 'fyw'))
    expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
});

for (let failure = 1; failure <= 6; failure += 1) {
  test(`the updater restores the entire installed set when activation rename ${failure} fails`, async () => {
    const directory = await fixture();
    let step = 0;
    const real = adapter(async (from, to) => {
      for (const name of names) expect(await Bun.file(join(directory, name)).exists()).toBe(true);
      step += 1;
      if (step === failure) throw new Error('injected rename failure');
      await rename(from, to);
      for (const name of names) expect(await Bun.file(join(directory, name)).exists()).toBe(true);
    });
    const { out, host } = await command(directory, {
      stage: async () => ({ directory, names }),
      swap: staged => real.swap(staged),
      rollback: dir => real.rollback(dir),
    });
    expect(out.exitCode).toBe(1);
    expect(host.trail).not.toContain('restart');
    for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
    // A second invocation first repairs an interrupted transaction; here recovery is an idempotent no-op.
    await adapter().stage('1.3.0', directory);
    for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
  });
}

for (let crash = 1; crash <= 5; crash += 1) {
  test(`a new updater repairs a process crash after rename ${crash}`, async () => {
    const directory = await fixture();
    const source = new URL('../../../src/adapters/update/standalone-release.ts', import.meta.url).href;
    const child = Bun.spawn(
      [
        process.execPath,
        '--eval',
        `
      import { rename } from 'node:fs/promises';
      import { StandaloneRelease } from ${JSON.stringify(source)};
      let step = 0;
      const adapter = new StandaloneRelease({ clientName: 'fy', platform: 'linux', arch: 'x64',
        binaries: ${JSON.stringify(names)}, keys: [], run: async () => ({ code: 0, stdout: '', stderr: '' }),
        rename: async (from, to) => { await rename(from, to); if (++step === ${crash}) process.exit(23); } });
      await adapter.swap({ directory: ${JSON.stringify(directory)}, names: ${JSON.stringify(names)} });
    `,
      ],
      { stdout: 'ignore', stderr: 'pipe' },
    );
    expect(await child.exited).toBe(23);
    const real = adapter();
    const { out } = await command(directory, real);
    // No signing key in this test build: recovery still runs BEFORE that refusal.
    expect(out.exitCode).toBe(1);
    for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
  });
}

test('a crash after backing up fy leaves it callable so the next updater can recover', async () => {
  const directory = await fixture();
  const source = new URL('../../../src/adapters/update/standalone-release.ts', import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      '--eval',
      `
    import { rename } from 'node:fs/promises';
    import { StandaloneRelease } from ${JSON.stringify(source)};
    const adapter = new StandaloneRelease({ clientName: 'fy', platform: 'linux', arch: 'x64',
      binaries: ${JSON.stringify(names)}, keys: [], run: async () => ({ code: 0, stdout: '', stderr: '' }),
      rename: async (from, to) => {
        if (String(from).endsWith('/fy.new')) process.exit(23);
        await rename(from, to);
      } });
    await adapter.swap({ directory: ${JSON.stringify(directory)}, names: ${JSON.stringify(names)} });
  `,
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  expect(await child.exited).toBe(23);
  for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
  await command(directory, adapter());
  for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
});

test('a failed cleanup before a second update cannot reuse the prior generation’s undo plan', async () => {
  const directory = await fixture();
  const real = adapter();
  await real.swap({ directory, names });
  await real.commit(directory);
  for (const name of names) await writeFile(join(directory, `${name}.new`), `later ${name}`);
  await rm(join(directory, 'fyd.previous'));
  await mkdir(join(directory, 'fyd.previous'));
  const { out } = await command(directory, {
    stage: async () => ({ directory, names }),
    swap: staged => real.swap(staged),
    rollback: dir => real.rollback(dir),
  });
  expect(out.exitCode).toBe(1);
  for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`new ${name}`);
});

for (let crash = 1; crash <= 6; crash += 1)
  test(`a crash after rollback rename ${crash} is repaired on the next updater run`, async () => {
    const directory = await fixture();
    const source = new URL('../../../src/adapters/update/standalone-release.ts', import.meta.url).href;
    const child = Bun.spawn(
      [
        process.execPath,
        '--eval',
        `
    import { rename } from 'node:fs/promises';
    import { StandaloneRelease } from ${JSON.stringify(source)};
    let undo = false, step = 0;
    const adapter = new StandaloneRelease({ clientName: 'fy', platform: 'linux', arch: 'x64', binaries: ${JSON.stringify(names)}, keys: [], run: async () => ({ code: 0, stdout: '', stderr: '' }),
      rename: async (from, to) => { await rename(from, to); if (undo && ++step === ${crash}) process.exit(23); } });
    await adapter.swap({ directory: ${JSON.stringify(directory)}, names: ${JSON.stringify(names)} });
    undo = true;
    await adapter.rollback(${JSON.stringify(directory)});
  `,
      ],
      { stdout: 'ignore', stderr: 'pipe' },
    );
    expect(await child.exited).toBe(23);
    await command(directory, adapter());
    for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
  });

test('a second refused preflight cannot undo the last successful generation', async () => {
  const directory = await fixture();
  const real = adapter();
  await real.swap({ directory, names });
  await real.commit(directory);
  // The new attempt fails BEFORE replacing the prior committed journal.
  for (const name of names) await writeFile(join(directory, `${name}.new`), `later ${name}`);
  await rm(join(directory, 'fyw.new'));
  const { out } = await command(directory, {
    lock: dir => real.lock(dir),
    recover: dir => real.recover(dir),
    stage: async () => ({ directory, names }),
    swap: staged => real.swap(staged),
    rollback: dir => real.rollback(dir),
  });
  expect(out.exitCode).toBe(1);
  for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`new ${name}`);
});

test('two updater commands serialize one installation from preflight through verification', async () => {
  const directory = await fixture();
  const first = adapter();
  const second = adapter();
  const reached = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  let secondStaged = false;
  const active = command(directory, {
    lock: dir => first.lock(dir),
    recover: dir => first.recover(dir),
    stage: async () => {
      reached.resolve();
      await proceed.promise;
      return { refused: 'fixture ends after preflight' };
    },
    swap: staged => first.swap(staged),
    rollback: dir => first.rollback(dir),
  });
  try {
    await reached.promise;
    const other = await command(directory, {
      lock: dir => second.lock(dir),
      recover: dir => second.recover(dir),
      stage: async () => {
        secondStaged = true;
        return { directory, names };
      },
      swap: staged => second.swap(staged),
      rollback: dir => second.rollback(dir),
    });
    expect(other.out.text).toContain('Another updater is using this installation');
    expect(secondStaged).toBe(false);
    for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
  } finally {
    proceed.resolve();
    await active;
  }
  // Releasing a lease keeps the inode and allows the next attempt to acquire it.
  const release = await second.lock(directory);
  release();
  release();
});

test('a concurrent updater cannot recover the live writer’s journal as though it had crashed', async () => {
  const directory = await fixture();
  const reached = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  const first = adapter(async (from, to) => {
    await rename(from, to);
    if (String(from).endsWith('/fy.new')) {
      reached.resolve();
      await proceed.promise;
    }
  });
  const second = adapter();
  const active = command(directory, {
    lock: dir => first.lock(dir),
    recover: dir => first.recover(dir),
    stage: async () => ({ directory, names }),
    swap: staged => first.swap(staged),
    rollback: dir => first.rollback(dir),
  });
  try {
    await reached.promise;
    const other = await command(directory, second);
    expect(other.out.text).toContain('Another updater is using this installation');
    expect(await readFile(join(directory, 'fy'), 'utf8')).toBe('new fy');
    expect(await readFile(join(directory, 'fyd'), 'utf8')).toBe('old fyd');
  } finally {
    proceed.resolve();
    await active;
  }
  // The fixture's old health response causes the first attempt's own rollback, after the lease covered its verification.
  for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(`old ${name}`);
});

const source = new URL('../../../src/adapters/update/standalone-release.ts', import.meta.url).href;
/** A child process that swaps, then runs `after`; `hook` runs inside the adapter's rename seam (`step` counts renames). */
async function crashingChild(directory: string, hook: string, after = ''): Promise<number> {
  const child = Bun.spawn(
    [
      process.execPath,
      '--eval',
      `
    import { rename } from 'node:fs/promises';
    import { StandaloneRelease } from ${JSON.stringify(source)};
    let step = 0;
    const adapter = new StandaloneRelease({ clientName: 'fy', platform: 'linux', arch: 'x64',
      binaries: ${JSON.stringify(names)}, keys: [], run: async () => ({ code: 0, stdout: '', stderr: '' }),
      rename: async (from, to) => { step += 1; ${hook}; await rename(from, to); } });
    await adapter.swap({ directory: ${JSON.stringify(directory)}, names: ${JSON.stringify(names)} });
    ${after}
  `,
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  return await child.exited;
}
const live = async (directory: string, content: (name: string) => string) => {
  for (const name of names) expect(await readFile(join(directory, name), 'utf8')).toBe(content(name));
};
const old = (name: string) => `old ${name}`;
const fresh = (name: string) => `new ${name}`;

test('a crash after activation and before the health check passed puts the old set back, and keeps every backup until then', async () => {
  const directory = await fixture();
  expect(await crashingChild(directory, '', 'process.exit(23);')).toBe(23);
  // The new set is live and unverified: each old inode is still on disk as a backup, and the journal is not committed.
  await live(directory, fresh);
  for (const name of names) expect(await readFile(join(directory, `${name}.previous`), 'utf8')).toBe(old(name));
  const real = adapter();
  expect(await real.pending(directory)).toBe(true);
  await live(directory, fresh);
  // The next update run recovers under the lock, before it plans anything.
  await command(directory, real);
  await live(directory, old);
  for (const name of names) expect(await Bun.file(join(directory, `${name}.previous`)).exists()).toBe(false);
  expect(await real.pending(directory)).toBe(false);
});

for (const [label, hook, kept] of [
  ['before the committing rename', 'if (step === 7) process.exit(23)', false],
  ['after the committing rename', '', true],
] as const)
  test(`a crash ${label} leaves ${kept ? 'the verified set' : 'an unverified set that the next run undoes'}`, async () => {
    const directory = await fixture();
    const after = `await adapter.commit(${JSON.stringify(directory)}); ${kept ? 'process.exit(23);' : ''}`;
    expect(await crashingChild(directory, hook, after)).toBe(23);
    const real = adapter();
    expect(await real.pending(directory)).toBe(!kept);
    await command(directory, real);
    await live(directory, kept ? fresh : old);
    if (kept)
      for (const name of names) expect(await readFile(join(directory, `${name}.previous`), 'utf8')).toBe(old(name));
  });

test('a swap that follows an unverified one puts the ORIGINAL set back first and never discards its backups', async () => {
  const directory = await fixture();
  await adapter().swap({ directory, names });
  for (const name of names) await writeFile(join(directory, `${name}.new`), `later ${name}`);
  // Recovery inside the swap restores the original set (and consumes the stale stage), then the swap refuses its missing stage.
  await expect(adapter().swap({ directory, names })).rejects.toThrow('daemon recovery is pending');
  await live(directory, old);
  for (const name of names) expect(await Bun.file(join(directory, `${name}.previous`)).exists()).toBe(false);
});

test('a verified commit is final: its attempt cannot undo it and no later run does', async () => {
  const directory = await fixture();
  const real = adapter();
  await real.swap({ directory, names });
  await real.commit(directory);
  await real.rollback(directory);
  expect(await real.recover(directory)).toBe(false);
  expect(await real.pending(directory)).toBe(false);
  await live(directory, fresh);
});

test('commit refuses when this attempt has no activation to make final', async () => {
  const directory = await fixture();
  await expect(adapter().commit(directory)).rejects.toThrow('no activation of this attempt');
  await adapter().swap({ directory, names });
  for (const name of names) await writeFile(join(directory, `${name}.new`), `later ${name}`);
  // Another process's activation is not this attempt's to commit.
  await expect(adapter().commit(directory)).rejects.toThrow('no activation of this attempt');
  const real = adapter();
  await real.recover(directory);
  await real.completeRecovery(directory);
  for (const name of names) await writeFile(join(directory, `${name}.new`), `later ${name}`);
  await real.swap({ directory, names });
  await real.commit(directory);
  await expect(real.commit(directory)).rejects.toThrow('no activation of this attempt');
});

test('a full update commits only after the new daemon serves, and that set is kept', async () => {
  const directory = await fixture();
  const real = adapter();
  const { out, host } = await command(directory, h => whole(real, h));
  expect(out.exitCode).toBeUndefined();
  expect(host.trail).toContain('restart');
  await live(directory, fresh);
  expect(await real.pending(directory)).toBe(false);
});

test('a full update that cannot record its commit retains the healthy set and every backup', async () => {
  const directory = await fixture();
  const real = adapter();
  const { out } = await command(directory, h => ({
    ...whole(real, h),
    commit: () => Promise.reject(new Error('read-only')),
  }));
  expect(out.exitCode).toBe(1);
  expect(out.text).toContain('installed and healthy, but not recorded');
  await live(directory, fresh);
  for (const name of names) expect(await readFile(join(directory, `${name}.previous`), 'utf8')).toBe(old(name));
});

test('--check is read-only: no lock file, no recovery, works on a read-only install, and says an unfinished update waits', async () => {
  const directory = await fixture();
  expect(await crashingChild(directory, '', 'process.exit(23);')).toBe(23);
  const before = (await readdir(directory)).sort();
  const journal = await readFile(join(directory, '.update-transaction.json'), 'utf8');
  await chmod(directory, 0o555);
  try {
    const { out } = await command(directory, adapter(), { check: true });
    expect(out.exitCode).toBeUndefined();
    expect(out.text).toContain('an unfinished update waits');
  } finally {
    await chmod(directory, 0o755);
  }
  expect((await readdir(directory)).sort()).toEqual(before);
  expect(await readFile(join(directory, '.update-transaction.json'), 'utf8')).toBe(journal);
  await live(directory, fresh);
});

test('--check on a clean install says nothing about an update and creates no lock file', async () => {
  const directory = await fixture();
  const { out } = await command(directory, adapter(), { check: true });
  expect(out.text).not.toContain('unfinished');
  expect((await readdir(directory)).includes('.update.lock')).toBe(false);
});

test('a journal that cannot be read counts as an unfinished update for --check', async () => {
  const directory = await fixture();
  await writeFile(join(directory, '.update-transaction.json'), '{not json');
  expect(await adapter().pending(directory)).toBe(true);
});

for (const failures of [1, 2])
  test(`a full update keeps a verified set when publishing committed errors ${failures} time(s) after rename`, async () => {
    const directory = await fixture();
    let attempts = 0;
    const real = adapter(async (from, to) => {
      const committing =
        String(from).endsWith('.json.tmp') && JSON.parse(await readFile(from, 'utf8')).phase === 'committed';
      await rename(from, to);
      if (committing && ++attempts <= failures) throw new Error('directory sync after committing rename');
    });
    const { out, host } = await command(directory, h => whole(real, h));
    expect(out.exitCode).toBe(failures === 1 ? undefined : 1);
    expect(attempts).toBe(2);
    expect(host.running).toBe('1.3.0');
    await live(directory, fresh);
    for (const name of names) expect(await readFile(join(directory, `${name}.previous`), 'utf8')).toBe(old(name));
    // A successful rename can already be visible even if its subsequent sync failed.
    expect(JSON.parse(await readFile(join(directory, '.update-transaction.json'), 'utf8')).phase).toBe('committed');
  });

test('an undo which cannot durably publish swapping touches no executable or backup, even after a committing publish', async () => {
  const directory = await fixture();
  let undo = false;
  const real = adapter(async (from, to) => {
    const phase = String(from).endsWith('.json.tmp') ? JSON.parse(await readFile(from, 'utf8')).phase : undefined;
    if (undo && phase === 'swapping') throw new Error('cannot record undo');
    await rename(from, to);
    if (phase === 'committed') throw new Error('commit sync failed');
  });
  await real.swap({ directory, names });
  await expect(real.commit(directory)).rejects.toThrow('commit sync failed');
  undo = true;
  await expect(real.rollback(directory)).rejects.toThrow('cannot record undo');
  await live(directory, fresh);
  for (const name of names) expect(await readFile(join(directory, `${name}.previous`), 'utf8')).toBe(old(name));
});

for (let crash = 1; crash <= 6; crash += 1)
  test(`undo after a committing publish crash at step ${crash} remains recoverable`, async () => {
    const directory = await fixture();
    const child = Bun.spawn(
      [
        process.execPath,
        '--eval',
        `
      import { readFile, rename } from 'node:fs/promises';
      import { StandaloneRelease } from ${JSON.stringify(source)};
      let undo = false, step = 0;
      const adapter = new StandaloneRelease({ clientName: 'fy', platform: 'linux', arch: 'x64', binaries: ${JSON.stringify(names)}, keys: [], run: async () => ({ code: 0, stdout: '', stderr: '' }),
        rename: async (from, to) => {
          const committed = String(from).endsWith('.json.tmp') && JSON.parse(await readFile(from, 'utf8')).phase === 'committed';
          await rename(from, to);
          if (committed) throw new Error('sync after commit');
          if (undo && ++step === ${crash}) process.exit(23);
        } });
      await adapter.swap({ directory: ${JSON.stringify(directory)}, names: ${JSON.stringify(names)} });
      try { await adapter.commit(${JSON.stringify(directory)}); } catch {}
      undo = true;
      await adapter.rollback(${JSON.stringify(directory)});
    `,
      ],
      { stdout: 'ignore', stderr: 'pipe' },
    );
    expect(await child.exited).toBe(23);
    await command(directory, adapter());
    await live(directory, old);
  });

/** Real journal and disk generations; a deterministic lifecycle models the process still serving the new generation. */
function recoveryHost(directory: string, running = true) {
  const path = join(directory, 'fyd');
  const host = new FakeHost(path, '1.3.0', running);
  const lifecycle = new FakeLifecycle(host, path);
  lifecycle.installed = () => ({
    path,
    source: 'PATH',
    version: readFileSync(path, 'utf8').startsWith('old') ? '1.2.3' : '1.3.0',
  });
  lifecycle.versionOf = () => lifecycle.installed().version;
  const restart = lifecycle.restart.bind(lifecycle);
  lifecycle.restart = async () => {
    host.versions.set(path, lifecycle.installed().version);
    await restart();
  };
  return { host, lifecycle, latest: new FakeLatest({ kind: 'failed', reason: 'release source unavailable' }) };
}

test('recovery reconciles the daemon before a failed release lookup, and a new invocation plans from the restored files', async () => {
  const directory = await fixture();
  await adapter().swap({ directory, names });
  const state = recoveryHost(directory);
  const first = await command(directory, adapter(), { yes: true }, state);
  expect(first.out.text).toContain('release source unavailable');
  expect(state.host.running).toBe('1.2.3');
  expect(state.host.trail).toEqual(['restart']);
  expect(await adapter().pending(directory)).toBe(false);
  const latest = new FakeLatest();
  const real = adapter();
  await command(
    directory,
    h => ({
      ...whole(real, h),
      stage: async () => {
        for (const name of names) await writeFile(join(directory, `${name}.new`), fresh(name));
        return { directory, names };
      },
    }),
    { yes: true },
    { ...state, latest },
  );
  expect(latest.currents).toEqual(['1.2.3']);
  expect(state.host.running).toBe('1.3.0');
  await live(directory, fresh);
});

test('failed daemon reconciliation leaves restored durable across read-only checks and the next retry', async () => {
  const directory = await fixture();
  await adapter().swap({ directory, names });
  const state = recoveryHost(directory);
  const restart = state.lifecycle.restart;
  state.lifecycle.restart = async () => {
    throw new Error('service restart refused');
  };
  await command(directory, adapter(), { yes: true }, state);
  expect(await adapter().pendingState(directory)).toBe('restored');
  expect(state.host.running).toBe('1.3.0');
  const journal = await readFile(join(directory, '.update-transaction.json'), 'utf8');
  const checked = await command(directory, adapter(), { check: true, json: true }, state);
  expect(JSON.parse(checked.out.text.replace(/^ok: /u, ''))).toMatchObject({
    unfinishedUpdateState: 'restored',
    current: '1.2.3',
  });
  expect(await readFile(join(directory, '.update-transaction.json'), 'utf8')).toBe(journal);
  // The SAME new daemon is still up. Retrying must reconcile it before even a failed release lookup.
  state.lifecycle.restart = restart;
  const retried = await command(directory, adapter(), { yes: true }, state);
  expect(retried.out.text).toContain('release source unavailable');
  expect(state.host.running).toBe('1.2.3');
  expect(await adapter().pendingState(directory)).toBeUndefined();
});

test('a stopped daemon remains stopped when recovered files are reconciled before a failed lookup', async () => {
  const directory = await fixture();
  await adapter().swap({ directory, names });
  const state = recoveryHost(directory, false);
  await command(directory, adapter(), { yes: true }, state);
  expect(state.host.running).toBeUndefined();
  expect(state.host.trail).toEqual([]);
  expect(await adapter().pendingState(directory)).toBeUndefined();
  await live(directory, old);
});

test('only a restored journal may be cleared, and a staged release cannot bypass daemon reconciliation', async () => {
  const directory = await fixture();
  const real = adapter();
  await expect(real.completeRecovery(directory)).rejects.toThrow('no restored update');
  await real.swap({ directory, names });
  await expect(real.completeRecovery(directory)).rejects.toThrow('no restored update');
  expect(await real.stage('1.3.0', directory)).toMatchObject({
    refused: expect.stringContaining('daemon recovery is pending'),
  });
  expect(await real.pendingState(directory)).toBe('restored');
});

/** Kill a real updater around its real transaction; only release delivery and the daemon process are deterministic doubles. */
async function interruptedUpdate(directory: string, point: 'shutdown' | 'swapped', running: boolean) {
  const fixtures = new URL('../../unit/update/fixtures.ts', import.meta.url).href;
  const support = new URL('../../unit/update/support.ts', import.meta.url).href;
  const updater = new URL('../../../src/lib/update/updater.ts', import.meta.url).href;
  const switcher = new URL('../../../src/lib/update/profile-switch.ts', import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      '--eval',
      `
    import { readFile, writeFile } from 'node:fs/promises';
    import { StandaloneRelease } from ${JSON.stringify(source)};
    import { DaemonUpdater } from ${JSON.stringify(updater)};
    import { NixProfileSwitch } from ${JSON.stringify(switcher)};
    import { FakeHost, FakeLifecycle, FakeFacts, FakePackages, FakeLatest, FakeReports, FakeUpdateView } from ${JSON.stringify(fixtures)};
    import { CapturedOutput, SteppingClock } from ${JSON.stringify(support)};
    const directory = ${JSON.stringify(directory)}, names = ${JSON.stringify(names)}, path = directory + '/fyd';
    const host = new FakeHost(path, '1.2.3', ${running});
    const lifecycle = new FakeLifecycle(host, path);
    lifecycle.restart = async () => {
      const journal = JSON.parse(await readFile(directory + '/.update-transaction.json', 'utf8'));
      if (journal.daemon?.running !== ${running} || journal.daemon?.home !== directory + '/owner') throw new Error('missing durable daemon state');
      await writeFile(directory + '/down', 'shutdown completed');
      process.kill(process.pid, 'SIGKILL');
    };
    const real = new StandaloneRelease({ clientName: 'fy', platform: 'linux', arch: 'x64', binaries: names, keys: [], run: async () => ({ code: 0, stdout: '', stderr: '' }) });
    real.stage = async () => ({ directory, names });
    const swap = real.swap.bind(real);
    real.swap = async (staged, daemon) => {
      await swap(staged, daemon);
      host.versions.set(path, '1.3.0');
      if (${JSON.stringify(point)} === 'swapped') process.kill(process.pid, 'SIGKILL');
    };
    const common = { home: directory + '/owner', lifecycleForHome: () => lifecycle,
      facts: new FakeFacts('standalone'), packages: new FakePackages(host, path), lifecycle,
      out: new CapturedOutput(), prompt: { ask: async () => 'n' }, interactive: () => false,
      product: 'ferretry', clientName: 'fy', daemonName: 'fyd' };
    await new DaemonUpdater({ ...common, latest: new FakeLatest(), standalone: real,
      switcher: new NixProfileSwitch({ ...common, homeDirectory: directory }), reports: new FakeReports(),
      updateView: new FakeUpdateView([0]), clock: new SteppingClock() }).update({ yes: true });
    process.exit(24);
  `,
    ],
    { cwd: directory, stdout: 'ignore', stderr: 'pipe' },
  );
  expect(await child.exited).toBe(137);
}

for (const [point, running] of [
  ['shutdown', true],
  ['swapped', true],
  ['swapped', false],
] as const) {
  test(`killed after ${point}, originally running=${running}: reconcile before a failed lookup, then retry`, async () => {
    // Arrange
    const directory = await fixture();
    await interruptedUpdate(directory, point, running);
    await live(directory, fresh);
    expect(await adapter().recoveryDaemon(directory)).toEqual({ running, home: join(directory, 'owner') });
    // A deliberate owner stop after a swap is indistinguishable from updater shutdown: original intent wins.
    const state = { ...recoveryHost(directory, false), homes: [] as string[] };
    // Act: release lookup fails, so recovery has to bring service back on its own.
    const first = await command(directory, adapter(), { yes: true }, state);
    // Assert
    expect(first.out.text).toContain('release source unavailable');
    expect(state.homes).toEqual([join(directory, 'owner')]);
    expect(state.host.running).toBe(running ? '1.2.3' : undefined);
    expect(state.host.trail).toEqual(running ? ['restart'] : []);
    expect(await adapter().pending(directory)).toBe(false);
    await live(directory, old);
    // A good retry starts from restored bytes and preserves the same original running/stopped choice.
    const latest = new FakeLatest();
    const real = adapter();
    const retry = await command(
      directory,
      h => ({
        ...whole(real, h),
        stage: async () => {
          for (const name of names) await writeFile(join(directory, `${name}.new`), fresh(name));
          return { directory, names };
        },
      }),
      { yes: true },
      { ...state, latest },
    );
    expect(retry.out.exitCode).toBeUndefined();
    expect(latest.currents).toEqual(['1.2.3']);
    expect(state.host.running).toBe(running ? '1.3.0' : undefined);
    expect(await real.pending(directory)).toBe(false);
    await live(directory, fresh);
  });
}

test('failure after a successful swap retains original daemon intent until a later recovery succeeds', async () => {
  const directory = await fixture();
  const state = { ...recoveryHost(directory), latest: new FakeLatest() };
  state.host.running = '1.2.3';
  state.lifecycle.restart = async () => {
    state.host.running = undefined;
    throw new Error('start refused');
  };
  const failed = await command(directory, h => whole(adapter(), h), { yes: true }, state);
  expect(failed.out.exitCode).toBe(1);
  expect(await adapter().pendingState(directory)).toBe('restored');
  expect(await adapter().recoveryDaemon(directory)).toEqual({ running: true, home: USER_HOME });
  const recovered = recoveryHost(directory, false);
  await command(directory, adapter(), { yes: true }, recovered);
  expect(recovered.host.running).toBe('1.2.3');
  expect(await adapter().pending(directory)).toBe(false);
});
