/**
 * The usage of a login shared with the terminal (`store: host`), on the kernel's REAL credentials root over a temporary FY_HOME: its reading
 * is kept in a small file by the login's id (percent, reset and time only, `0600` in a `0700` folder), an older reading never replaces a
 * newer one, nobody else's folder is reached, and a login with no store to read has no file at all.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootName, RootsPort } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { OwnedLoginStore } from '../../../daemon/adapters/credentials/owned-store.ts';

const NOW = Date.parse('2026-12-24T22:00:00Z');
const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

async function fixture() {
  const fyHome = await mkdtemp(join(tmpdir(), 'logins-host-usage-'));
  homes.push(fyHome);
  const base = join(fyHome, 'state', 'logins', 'credentials');
  await mkdir(base, { recursive: true, mode: 0o700 });
  const roots: RootsPort = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home: fyHome, plugin: 'logins', worktrees: `${fyHome}-worktrees` },
    ['credentials'] as readonly RootName[],
    () => undefined,
  );
  const store = new OwnedLoginStore(roots.root('credentials'), () => NOW);
  const ports = store.statusPorts({
    anthropic: {} as never,
    codex: {} as never,
    refresh: { refresh: async () => ({ outcome: 'ran' }) },
    usageIntervalMs: 60_000,
  });
  return { base, store, ports, root: roots.root('credentials') };
}

/** A login the terminal signed in (`store: host`): its sign-in is the terminal's own and is never read or copied here. */
const host = (id: string) =>
  ({
    id,
    resolution: {
      harness: 'claude',
      store: 'host',
      secureStorage: 'made-up',
      storageDirectory: '/made-up/home/.claude',
      credentialFile: '/made-up/home/.claude/.credentials.json',
    },
  }) as never;
const reading = (at: number, usedPercent: number, resetAt?: number) =>
  ({
    version: 1,
    source: 'claude-statusline',
    at,
    fiveHour: { usedPercent, ...(resetAt === undefined ? {} : { resetAt }) },
  }) as const;

describe('the usage of a login shared with the terminal', () => {
  test('is recorded by the login’s id: one JSON line, replaced whole, private, and read back where the owned ones are read', async () => {
    const f = await fixture();
    const first = reading(NOW - 60_000, 40);
    const second = reading(NOW, 96, NOW + 3_600_000);

    expect(await f.ports.passiveUsage(host('terminal-login'))).toBeUndefined();
    await f.store.recordPassiveUsage(host('terminal-login'), first);
    await f.store.recordPassiveUsage(host('terminal-login'), second);

    const file = join(f.base, 'terminal-login', 'usage.json');
    expect(await readFile(file, 'utf8')).toBe(`${JSON.stringify(second)}\n`);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(f.base, 'terminal-login'))).mode & 0o777).toBe(0o700);
    expect(await f.ports.passiveUsage(host('terminal-login'))).toEqual(second);
    // Only the reading is kept there: no sign-in, no token, no copy of anything.
    expect(await readdir(join(f.base, 'terminal-login'))).toEqual(['usage.json']);
  });

  test('is read from the file `fy statusline` writes for that id, and kept apart per login', async () => {
    const f = await fixture();
    await mkdir(join(f.base, 'one'));
    const record = reading(NOW - 1_000, 12, NOW + 3_600_000);
    await writeFile(join(f.base, 'one', 'usage.json'), `${JSON.stringify(record)}\n`, { mode: 0o600 });

    expect(await f.ports.passiveUsage(host('one'))).toEqual(record);
    expect(await f.ports.passiveUsage(host('two'))).toBeUndefined();
  });

  test('never lets an older reading replace a newer one, also after a restart, and never a lower figure of an older time', async () => {
    const f = await fixture();
    const file = join(f.base, 'terminal-login', 'usage.json');
    await f.store.recordPassiveUsage(host('terminal-login'), reading(NOW, 96, NOW + 3_600_000));
    await f.store.recordPassiveUsage(host('terminal-login'), reading(NOW - 5_000, 10));
    expect(await readFile(file, 'utf8')).toBe(`${JSON.stringify(reading(NOW, 96, NOW + 3_600_000))}\n`);

    const restarted = new OwnedLoginStore(f.root, () => NOW);
    await restarted.recordPassiveUsage(host('terminal-login'), reading(NOW - 1, 5));
    expect(await readFile(file, 'utf8')).toBe(`${JSON.stringify(reading(NOW, 96, NOW + 3_600_000))}\n`);

    await restarted.recordPassiveUsage(host('terminal-login'), reading(NOW + 1, 97, NOW + 3_600_000));
    expect(await readFile(file, 'utf8')).toBe(`${JSON.stringify(reading(NOW + 1, 97, NOW + 3_600_000))}\n`);
  });

  test('writes nothing for an id that is not one plain name, and reads nothing for it', async () => {
    const f = await fixture();
    for (const id of ['', '..', '../escape', 'a/b', '.hidden', '-flag', 'with space\n']) {
      await f.store.recordPassiveUsage(host(id), reading(NOW, 99));
      expect(await f.ports.passiveUsage(host(id)), JSON.stringify(id)).toBeUndefined();
    }
    expect(await readdir(f.base)).toEqual([]);
  });

  test('has no file for a login with no store to read: an environment login, or a host store that cannot be reached', async () => {
    const f = await fixture();
    const environment = { id: 'a-key', resolution: { harness: 'claude', store: 'environment', env: {} } } as never;
    const unreachable = {
      id: 'gone',
      resolution: { harness: 'claude', store: 'host', unavailable: 'no home' },
    } as never;

    await f.store.recordPassiveUsage(environment, reading(NOW, 99));
    await f.store.recordPassiveUsage(unreachable, reading(NOW, 99));

    expect(await f.ports.passiveUsage(environment)).toBeUndefined();
    expect(await f.ports.passiveUsage(unreachable)).toBeUndefined();
    expect(await readdir(f.base)).toEqual([]);
  });

  test('refuses a file that is not a reading: a wrong shape, extra keys, or anything beyond the percent, the reset and the time', async () => {
    const f = await fixture();
    await mkdir(join(f.base, 'odd'));
    const file = join(f.base, 'odd', 'usage.json');

    await writeFile(file, `${JSON.stringify({ ...reading(NOW, 50), cwd: '/somewhere', model: 'made-up' })}\n`);
    expect(await f.ports.passiveUsage(host('odd'))).toBeUndefined();
    await writeFile(file, 'not json');
    expect(await f.ports.passiveUsage(host('odd'))).toBeUndefined();
  });

  describe('a real read replaces the stored passive number', () => {
    test('a lower figure of the same window takes its place, and the next status-line number counts again', async () => {
      const f = await fixture();
      const reset = NOW + 3_600_000;
      await f.store.recordPassiveUsage(host('terminal-login'), reading(NOW - 60_000, 96, reset));
      // The status line alone would drop 4 (lower, same reset):
      await f.store.recordPassiveUsage(host('terminal-login'), reading(NOW - 30_000, 4, reset));
      expect((await f.ports.passiveUsage(host('terminal-login')))?.fiveHour?.usedPercent).toBe(96);

      await f.ports.rebasePassiveUsage?.(host('terminal-login'), reading(NOW - 20_000, 3, reset));
      await f.store.recordPassiveUsage(host('terminal-login'), reading(NOW - 10_000, 4, reset));

      expect(await f.ports.passiveUsage(host('terminal-login'))).toEqual(reading(NOW - 10_000, 4, reset));
    });

    test('never replaces a passive record newer than the read', async () => {
      const f = await fixture();
      await f.store.recordPassiveUsage(host('terminal-login'), reading(NOW, 50, NOW + 3_600_000));

      await f.ports.rebasePassiveUsage?.(host('terminal-login'), reading(NOW - 60_000, 3, NOW + 3_600_000));

      expect((await f.ports.passiveUsage(host('terminal-login')))?.fiveHour?.usedPercent).toBe(50);
    });
  });

  describe('the number belongs to the sign-in it was taken under (hostPassiveUsage)', () => {
    const reset = NOW + 3_600_000;
    const seen = async (f: Awaited<ReturnType<typeof fixture>>, id: string) =>
      JSON.parse(await readFile(join(f.base, id, 'seen-sign-in.json'), 'utf8')) as unknown;

    test('a sign-in nobody has recorded yet takes the old number away and keeps only the digest', async () => {
      const f = await fixture();
      await mkdir(join(f.base, 'terminal-login'));
      await writeFile(
        join(f.base, 'terminal-login', 'usage.json'),
        `${JSON.stringify(reading(NOW - 1_000, 96, reset))}\n`,
      );

      expect(await f.store.hostPassiveUsage(host('terminal-login'), 'aaaa1111aaaa1111')).toBeUndefined();

      expect(await f.ports.passiveUsage(host('terminal-login'))).toBeUndefined();
      expect(await seen(f, 'terminal-login')).toEqual({ format: 1, signIn: 'aaaa1111aaaa1111' });
      expect(await readdir(join(f.base, 'terminal-login'))).toEqual(['seen-sign-in.json']);
    });

    test('the same sign-in shows the number, also in a new store over the same folder (a restart)', async () => {
      const f = await fixture();
      await f.store.hostPassiveUsage(host('terminal-login'), 'aaaa1111aaaa1111');
      const record = reading(NOW - 1_000, 64, reset);
      await f.store.recordPassiveUsage(host('terminal-login'), record);

      expect(await f.store.hostPassiveUsage(host('terminal-login'), 'aaaa1111aaaa1111')).toEqual(record);
      const again = new OwnedLoginStore(f.root, () => NOW);
      expect(await again.hostPassiveUsage(host('terminal-login'), 'aaaa1111aaaa1111')).toEqual(record);
    });

    test('another sign-in removes the old account\u2019s 96 and then takes a lower number of the new one', async () => {
      const f = await fixture();
      await f.store.hostPassiveUsage(host('terminal-login'), 'aaaa1111aaaa1111');
      await f.store.recordPassiveUsage(host('terminal-login'), reading(NOW - 60_000, 96, reset));

      expect(await f.store.hostPassiveUsage(host('terminal-login'), 'bbbb2222bbbb2222')).toBeUndefined();
      await f.store.recordPassiveUsage(host('terminal-login'), reading(NOW - 1_000, 12, reset));

      expect((await f.store.hostPassiveUsage(host('terminal-login'), 'bbbb2222bbbb2222'))?.fiveHour?.usedPercent).toBe(
        12,
      );
      expect(await seen(f, 'terminal-login')).toEqual({ format: 1, signIn: 'bbbb2222bbbb2222' });
    });

    test('a sign-in that cannot be named changes nothing and shows nothing', async () => {
      const f = await fixture();
      await f.store.hostPassiveUsage(host('terminal-login'), 'aaaa1111aaaa1111');
      await f.store.recordPassiveUsage(host('terminal-login'), reading(NOW - 1_000, 96, reset));

      expect(await f.store.hostPassiveUsage(host('terminal-login'), undefined)).toBeUndefined();

      expect((await f.ports.passiveUsage(host('terminal-login')))?.fiveHour?.usedPercent).toBe(96);
      expect(await f.store.hostPassiveUsage(host('terminal-login'), 'aaaa1111aaaa1111')).toBeDefined();
    });

    test('keeps a digest only: no token, no address, a private file; and a login with no folder has none', async () => {
      const f = await fixture();
      await f.store.hostPassiveUsage(host('terminal-login'), 'aaaa1111aaaa1111');

      const file = join(f.base, 'terminal-login', 'seen-sign-in.json');
      expect(await readFile(file, 'utf8')).toBe('{"format":1,"signIn":"aaaa1111aaaa1111"}\n');
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect(await f.store.hostPassiveUsage(host('../escape'), 'aaaa1111aaaa1111')).toBeUndefined();
      expect(await readdir(f.base)).toEqual(['terminal-login']);
    });
  });
});
