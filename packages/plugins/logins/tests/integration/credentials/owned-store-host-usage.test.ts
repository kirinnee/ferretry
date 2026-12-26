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
import { CredentialStatusService, localCredentialFacts } from '../../../daemon/lib/credentials/credential-status.ts';
import { cacheNamesOf } from '../../../daemon/lib/credentials/credential-folder.ts';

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

  test('has no file for a login with no store to read: an environment login', async () => {
    const f = await fixture();
    const environment = { id: 'a-key', resolution: { harness: 'claude', store: 'environment', env: {} } } as never;

    await f.store.recordPassiveUsage(environment, reading(NOW, 99));

    expect(await f.ports.passiveUsage(environment)).toBeUndefined();
    expect(await readdir(f.base)).toEqual([]);
  });

  test('through the service\u2019s own view, a terminal login from the CATALOG over a real folder shows 64 as fy statusline wrote it, and its sign-in is kept', async () => {
    const f = await fixture();
    const catalog = f.store.catalog(
      () => new Map([['terminal-login', { harness: 'claude-code' as const, store: 'host' as const }]]),
    );
    const entry = await catalog.entry('terminal-login');
    const subject = { id: entry.id, resolution: entry.resolution };
    const signIn = 'c'.repeat(32);
    const service = new CredentialStatusService(
      f.store.statusPorts({
        anthropic: {} as never,
        codex: {} as never,
        refresh: { refresh: async () => ({ outcome: 'ran' }) },
        usageIntervalMs: 60_000,
        hostFacts: async () => ({
          outcome: 'found',
          facts: localCredentialFacts('claude', { outcome: 'found', blob: '{}' }, undefined),
          signIn,
        }),
      }),
    );
    const write = async (percent: number) => {
      await mkdir(join(f.base, 'terminal-login'), { recursive: true });
      await writeFile(
        join(f.base, 'terminal-login', 'usage.json'),
        `${JSON.stringify(reading(NOW - 1_000, percent, NOW + 3_600_000))}\n`,
        { mode: 0o600 },
      );
    };

    // what stood there before the first look is "before"; the status line's next higher number is the account's own
    await write(63);
    expect((await service.view(subject)).usage.fiveHour).toEqual({});
    await write(64);
    expect((await service.view(subject)).usage.fiveHour).toEqual({ usedPercent: 64, resetAt: NOW + 3_600_000 });
    expect(JSON.parse(await readFile(join(f.base, 'terminal-login', 'seen-sign-in.json'), 'utf8'))).toMatchObject({
      format: 1,
      signIn,
      counted: [{ resetAt: NOW + 3_600_000, usedPercent: 64 }],
    });
  });

  test('the terminal\u2019s CODEX login from the catalog gets no folder: the number is written nowhere and shown nowhere', async () => {
    const f = await fixture();
    const catalog = f.store.catalog(
      () => new Map([['codex-terminal', { harness: 'codex' as const, store: 'host' as const }]]),
    );
    const entry = await catalog.entry('codex-terminal');
    const subject = { id: entry.id, resolution: entry.resolution } as never;

    await f.store.recordPassiveUsage(subject, reading(NOW, 99, NOW + 3_600_000));
    await f.ports.rebasePassiveUsage?.(subject, reading(NOW, 98, NOW + 3_600_000));

    expect(await f.ports.passiveUsage(subject)).toBeUndefined();
    expect(await readdir(f.base)).toEqual([]);
  });

  test('a login of the terminal as the CATALOG gives it (its store is "unavailable" to us, its folder is ours) is recorded, read and tied to its sign-in', async () => {
    const f = await fixture();
    const catalog = f.store.catalog(
      () => new Map([['terminal-login', { harness: 'claude-code' as const, store: 'host' as const }]]),
    );
    const entry = await catalog.entry('terminal-login');
    // The catalog's own answer, as production has it: not a hand-made login.
    expect('unavailable' in entry.resolution).toBe(true);
    const subject = { id: entry.id, resolution: entry.resolution } as never;
    const record = reading(NOW - 1_000, 64, NOW + 3_600_000);

    await f.store.recordPassiveUsage(subject, record);
    expect(await f.ports.passiveUsage(subject)).toEqual(record);
    expect(await f.store.hostPassiveUsage(subject, 'a'.repeat(32))).toBeUndefined();
    await mkdir(join(f.base, 'terminal-login'), { recursive: true });
    await writeFile(
      join(f.base, 'terminal-login', 'usage.json'),
      `${JSON.stringify(reading(NOW, 65, NOW + 3_600_000))}\n`,
    );
    expect((await f.store.hostPassiveUsage(subject, 'a'.repeat(32)))?.fiveHour?.usedPercent).toBe(65);
    expect(JSON.parse(await readFile(join(f.base, 'terminal-login', 'seen-sign-in.json'), 'utf8'))).toMatchObject({
      format: 1,
      signIn: 'a'.repeat(32),
    });
    await f.ports.rebasePassiveUsage?.(subject, reading(NOW + 1, 40, NOW + 3_600_000));
    expect((await f.ports.passiveUsage(subject))?.fiveHour?.usedPercent).toBe(40);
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
    const A = 'a'.repeat(32);
    const B = 'b'.repeat(32);
    const usageOf = (f: Awaited<ReturnType<typeof fixture>>, id: string) => join(f.base, id, 'usage.json');
    const seenOf = async (f: Awaited<ReturnType<typeof fixture>>, id: string) =>
      JSON.parse(await readFile(join(f.base, id, 'seen-sign-in.json'), 'utf8')) as unknown;
    /** What `fy statusline` does: one JSON line, the file replaced whole. */
    const statusLine = async (
      f: Awaited<ReturnType<typeof fixture>>,
      id: string,
      record: ReturnType<typeof reading>,
    ) => {
      await mkdir(join(f.base, id), { recursive: true });
      await writeFile(usageOf(f, id), `${JSON.stringify(record)}\n`, { mode: 0o600 });
    };

    test('a first look takes what stands in usage.json away, keeps only a digest and the windows, and the next higher number counts', async () => {
      const f = await fixture();
      await statusLine(f, 'terminal-login', reading(NOW - 1_000, 96, reset));

      expect(await f.store.hostPassiveUsage(host('terminal-login'), A)).toBeUndefined();

      expect(await f.ports.passiveUsage(host('terminal-login'))).toBeUndefined();
      expect(await seenOf(f, 'terminal-login')).toEqual({
        format: 1,
        signIn: A,
        counted: [],
        before: [{ resetAt: reset, usedPercent: 96 }],
        settled: false,
      });
      expect(await readdir(join(f.base, 'terminal-login'))).toEqual(['seen-sign-in.json']);

      await statusLine(f, 'terminal-login', reading(NOW, 97, reset));
      expect((await f.store.hostPassiveUsage(host('terminal-login'), A))?.fiveHour?.usedPercent).toBe(97);
    });

    test('(5) the number it counted stays after a restart: a new store over the same folder shows it', async () => {
      const f = await fixture();
      await f.store.hostPassiveUsage(host('terminal-login'), A);
      const record = reading(NOW - 1_000, 64, reset);
      await statusLine(f, 'terminal-login', record);

      expect(await f.store.hostPassiveUsage(host('terminal-login'), A)).toEqual(record);
      const again = new OwnedLoginStore(f.root, () => NOW);
      expect(await again.hostPassiveUsage(host('terminal-login'), A)).toEqual(record);
      expect((await seenOf(f, 'terminal-login')) as { counted: unknown }).toMatchObject({
        counted: [{ resetAt: reset, usedPercent: 64 }],
      });
    });

    test('(a) another sign-in: the old account\u2019s 96 is removed, an idle redraw of it is refused and removed, and the new account\u2019s lower number with an earlier reset lands', async () => {
      const f = await fixture();
      await f.store.hostPassiveUsage(host('terminal-login'), A);
      await statusLine(f, 'terminal-login', reading(NOW - 60_000, 96, reset + 3_600_000));
      expect((await f.store.hostPassiveUsage(host('terminal-login'), A))?.fiveHour?.usedPercent).toBe(96);

      // the terminal signs in to another account; an idle ferret of the old one draws its status line again
      await statusLine(f, 'terminal-login', reading(NOW - 10, 96, reset + 3_600_000));
      expect(await f.store.hostPassiveUsage(host('terminal-login'), B)).toBeUndefined();
      await expect(stat(usageOf(f, 'terminal-login'))).rejects.toThrow();

      await statusLine(f, 'terminal-login', reading(NOW, 12, reset));
      expect((await f.store.hostPassiveUsage(host('terminal-login'), B))?.fiveHour?.usedPercent).toBe(12);
      expect(await seenOf(f, 'terminal-login')).toMatchObject({ signIn: B, settled: true });
    });

    test('(c) a switch while the daemon was off: the first look finds the old account\u2019s windows in what was counted', async () => {
      const f = await fixture();
      await f.store.hostPassiveUsage(host('terminal-login'), A);
      await statusLine(f, 'terminal-login', reading(NOW - 1_000, 96, reset));
      await f.store.hostPassiveUsage(host('terminal-login'), A);
      // restart under another sign-in, the old account's number still standing
      const again = new OwnedLoginStore(f.root, () => NOW);
      expect(await again.hostPassiveUsage(host('terminal-login'), B)).toBeUndefined();
      await expect(stat(usageOf(f, 'terminal-login'))).rejects.toThrow();
    });

    test('(d) a record that is mixed, one window of each account, is refused and removed whole', async () => {
      const f = await fixture();
      await f.store.hostPassiveUsage(host('terminal-login'), A);
      await statusLine(f, 'terminal-login', reading(NOW - 1_000, 96, reset));
      await f.store.hostPassiveUsage(host('terminal-login'), A);

      await statusLine(f, 'terminal-login', {
        version: 1,
        source: 'claude-statusline',
        at: NOW,
        fiveHour: { usedPercent: 96, resetAt: reset },
        weekly: { usedPercent: 5, resetAt: NOW + 5 * 3_600_000 },
      } as never);
      expect(await f.store.hostPassiveUsage(host('terminal-login'), B)).toBeUndefined();
      await expect(stat(usageOf(f, 'terminal-login'))).rejects.toThrow();
    });

    test('(e) two looks at once are one decision, one after the other', async () => {
      const f = await fixture();
      await statusLine(f, 'terminal-login', reading(NOW - 1_000, 64, reset));

      const [first, second] = await Promise.all([
        f.store.hostPassiveUsage(host('terminal-login'), A),
        f.store.hostPassiveUsage(host('terminal-login'), A),
      ]);

      // the first look removed what stood there; the second saw the file already gone and the digest already kept
      expect(first).toBeUndefined();
      expect(second).toBeUndefined();
      expect(await seenOf(f, 'terminal-login')).toMatchObject({
        signIn: A,
        before: [{ resetAt: reset, usedPercent: 64 }],
      });
    });

    test('(g) a broken seen-sign-in.json is the same as none: no number, no throw, and a good file after', async () => {
      const f = await fixture();
      await mkdir(join(f.base, 'terminal-login'));
      await writeFile(join(f.base, 'terminal-login', 'seen-sign-in.json'), '{not json');
      await statusLine(f, 'terminal-login', reading(NOW - 1_000, 96, reset));

      expect(await f.store.hostPassiveUsage(host('terminal-login'), A)).toBeUndefined();

      expect(await seenOf(f, 'terminal-login')).toMatchObject({ format: 1, signIn: A });
    });

    test('(h) the build before opens the folder as it did: usage.json keeps its shape, and a sweep leaves the new file alone', async () => {
      const f = await fixture();
      await f.store.hostPassiveUsage(host('terminal-login'), A);
      const record = reading(NOW - 1_000, 64, reset);
      await statusLine(f, 'terminal-login', record);
      await f.store.hostPassiveUsage(host('terminal-login'), A);

      // the read the build before makes, and the one thing it does to a folder
      expect(await f.ports.passiveUsage(host('terminal-login'))).toEqual(record);
      expect(cacheNamesOf(await readdir(join(f.base, 'terminal-login')), false)).toEqual([]);
    });

    test('a sign-in nobody could name changes nothing; the file keeps a digest and windows only, private; a login with no folder has none', async () => {
      const f = await fixture();
      await statusLine(f, 'terminal-login', reading(NOW - 1_000, 96, reset));

      expect(await f.store.hostPassiveUsage(host('terminal-login'), '')).toBeUndefined();
      expect(await readdir(join(f.base, 'terminal-login'))).toEqual(['usage.json']);

      await f.store.hostPassiveUsage(host('terminal-login'), A);
      const file = join(f.base, 'terminal-login', 'seen-sign-in.json');
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect(await readFile(file, 'utf8')).not.toMatch(/token|@|sk-/u);
      expect(await f.store.hostPassiveUsage(host('../escape'), A)).toBeUndefined();
      expect(await readdir(f.base)).toEqual(['terminal-login']);
    });
  });
});
