import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StandaloneRelease } from '../../../src/adapters/update/standalone-release.ts';
import { DaemonUpdater } from '../../../src/lib/update/updater.ts';
import { NixProfileSwitch } from '../../../src/lib/update/profile-switch.ts';
import type { IStandaloneReleasePort } from '../../../src/lib/update/ports.ts';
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

async function command(directory: string, standalone: IStandaloneReleasePort) {
  const daemonPath = join(directory, 'fyd');
  const host = new FakeHost(daemonPath, '1.2.3', true);
  const lifecycle = new FakeLifecycle(host, daemonPath);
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
    ...common,
    latest: new FakeLatest(),
    standalone,
    switcher: new NixProfileSwitch({ ...common, homeDirectory: USER_HOME }),
    reports: new FakeReports(),
    updateView: new FakeUpdateView([0]),
    clock: new SteppingClock(1_000),
  });
  await updater.update({ yes: true });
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
        if (from.endsWith('/fy.new')) process.exit(23);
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

for (let crash = 1; crash <= 5; crash += 1)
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
  // The new attempt fails BEFORE replacing the prior activated journal.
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
