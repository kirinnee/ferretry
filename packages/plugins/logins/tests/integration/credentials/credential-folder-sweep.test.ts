/**
 * A login folder holds only its sign-in, on the kernel's REAL credentials root over a temporary FY_HOME.
 *
 * A fake `codex` stands in for the harness. MEASURED at codex-cli 0.170.0 (a fresh CODEX_HOME, no login, 12 s of
 * `codex app-server`): 8,467 entries — `.tmp/plugins` (a clone), `skills/.system`, four SQLite databases with wal and shm, and
 * `installation_id`. The stand-in writes the same shapes, ten thousand entries of them, and writes its `auth.json` BOTH
 * ways a harness might: by temp file and rename, and in place. The login's `auth.json` must hold the new token afterwards
 * either way, the caches must be gone, and nothing the sweep does not name may be touched.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootName, RootsPort } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import type { LoginFile } from '../../../contract/index.ts';
import { OwnedLoginStore } from '../../../daemon/adapters/credentials/owned-store.ts';
import { loginFoldersCheck } from '../../../daemon/lib/credentials/credential-folder.ts';

// Ten thousand real files are written by a test: allow for a loaded box.
setDefaultTimeout(120_000);

const NOW = Date.parse('2026-12-18T09:00:00Z');
const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

async function fixture(now: () => number = () => NOW) {
  const fyHome = await mkdtemp(join(tmpdir(), 'logins-folder-sweep-'));
  homes.push(fyHome);
  const base = join(fyHome, 'state', 'logins', 'credentials');
  await mkdir(base, { recursive: true, mode: 0o700 });
  const roots: RootsPort = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home: fyHome, plugin: 'logins', worktrees: `${fyHome}-worktrees` },
    ['credentials'] as readonly RootName[],
    () => undefined,
  );
  const store = new OwnedLoginStore(roots.root('credentials'), now);
  const logins = new Map<string, LoginFile>([
    ['team', { harness: 'codex', store: 'ferretry' } as LoginFile],
    ['work', { harness: 'claude-code', store: 'ferretry' } as LoginFile],
  ]);
  return { base, fyHome, store, catalog: store.catalog(() => logins) };
}

const folderOf = (base: string, id: string): string => join(base, id);

/** What Codex leaves in its home: a plugin clone of `files` entries under `.tmp`, skills, SQLite files and an install id. */
async function writeCodexCaches(home: string, files = 10_000): Promise<void> {
  const clone = join(home, '.tmp', 'plugins', 'plugins');
  const per = 100;
  for (let dir = 0; dir < files / per; dir += 1) {
    const folder = join(clone, `plugin-${dir}`);
    await mkdir(folder, { recursive: true });
    await Promise.all(Array.from({ length: per }, (_, file) => writeFile(join(folder, `f${file}`), 'x')));
  }
  await mkdir(join(home, 'skills', '.system', 'imagegen'), { recursive: true });
  for (const name of ['state_5.sqlite', 'state_5.sqlite-wal', 'state_5.sqlite-shm', 'logs_2.sqlite', 'installation_id'])
    await writeFile(join(home, name), 'db');
}

/** The harness's own sign-in write: by temp file and rename (which replaces a link), or in place (which writes through one). */
async function writeAuth(home: string, token: string, how: 'rename' | 'in-place'): Promise<void> {
  const body = JSON.stringify({ tokens: { access_token: token } });
  if (how === 'in-place') {
    await writeFile(join(home, 'auth.json'), body);
    return;
  }
  await writeFile(join(home, 'auth.json.tmp'), body);
  await rename(join(home, 'auth.json.tmp'), join(home, 'auth.json'));
}

/** A fake `codex app-server`: the caches a real one measured, and a renewed token. */
const fakeCodex = (how: 'rename' | 'in-place', token: string) => async (home: string) => {
  await writeCodexCaches(home);
  await writeAuth(home, token, how);
};

/** The login's own files, which nothing may remove. */
async function keepers(home: string): Promise<void> {
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: 'old' } }));
  await writeFile(join(home, 'usage.json'), '{}');
  await writeFile(join(home, 'config.toml'), 'cli_auth_credentials_store = "file"\n');
  await writeFile(join(home, 'notes.txt'), 'unknown names stay');
  await mkdir(join(home, 'sign-in'), { recursive: true });
  await writeFile(join(home, 'sign-in', '.claude.json'), '{}');
}

const KEPT = ['auth.json', 'config.toml', 'notes.txt', 'sign-in', 'usage.json'];
const names = async (path: string): Promise<string[]> => (await readdir(path)).sort();
const tokenIn = async (home: string): Promise<string> =>
  (JSON.parse(await readFile(join(home, 'auth.json'), 'utf8')) as { tokens: { access_token: string } }).tokens
    .access_token;

/** The status ports' refresh with the fake codex standing in for the real harness. */
function refreshWith(f: Awaited<ReturnType<typeof fixture>>, run: (home: string) => Promise<void>) {
  const ports = f.store.statusPorts({
    anthropic: undefined as never,
    codex: undefined as never,
    activeUsage: async () => undefined as never,
    usageIntervalMs: 60_000,
    refresh: {
      refresh: async target => {
        await run(target.home);
        return { outcome: 'ran', evidence: { codes: [], unauthorized: false } };
      },
    },
  });
  return (home: string) =>
    ports.refresh.refresh({ kind: 'codex', accountId: 'team', home } as never, async () => false);
}

describe.each(['rename', 'in-place'] as const)('a Codex renewal that writes auth.json %s', how => {
  test('should leave the new token in the login’s own auth.json and nothing but the login’s files beside it', async () => {
    const f = await fixture();
    const home = folderOf(f.base, 'team');
    await keepers(home);
    await writeCodexCaches(home, 2_000); // what an earlier run left behind: cleared BEFORE the next child starts
    const refresh = refreshWith(f, fakeCodex(how, 'renewed-token'));

    const attempt = await refresh(home);

    expect(attempt.outcome).toBe('ran');
    expect(await tokenIn(home)).toBe('renewed-token');
    expect(await names(home)).toEqual(KEPT);
    expect(await readFile(join(home, 'usage.json'), 'utf8')).toBe('{}');
    expect(await readFile(join(home, 'notes.txt'), 'utf8')).toBe('unknown names stay');
    expect(await readFile(join(home, 'sign-in', '.claude.json'), 'utf8')).toBe('{}');
  });
});

describe('a harness sign-in or sign-out in the login folder', () => {
  test('should sweep the caches around the child the target runs, and keep the token the child wrote', async () => {
    const f = await fixture();
    const home = folderOf(f.base, 'team');
    await keepers(home);
    const target = f.catalog.signInTarget(await f.catalog.entry('team'));
    if (target.kind !== 'store') throw new Error('expected a store target');

    await target.around(() => fakeCodex('rename', 'signed-in')(home));

    expect(await tokenIn(home)).toBe('signed-in');
    expect(await names(home)).toEqual(KEPT);
  });

  test('should sweep around a sign-out child the same way', async () => {
    const f = await fixture();
    const home = folderOf(f.base, 'team');
    await keepers(home);

    await f.catalog.aroundChild(
      (await f.catalog.entry('team')).resolution as never,
      async () => await writeCodexCaches(home, 500),
    );

    expect(await names(home)).toEqual(KEPT);
  });

  test('should still let a sign-out delete auth.json: the sweep removes the caches and never puts the login back', async () => {
    const f = await fixture();
    const home = folderOf(f.base, 'team');
    await keepers(home);

    await f.catalog.aroundChild((await f.catalog.entry('team')).resolution as never, async () => {
      await writeCodexCaches(home, 500);
      await rm(join(home, 'auth.json')); // what `codex logout` does
    });

    expect(await names(home)).toEqual(KEPT.filter(name => name !== 'auth.json'));
    expect(await readFile(join(home, 'usage.json'), 'utf8')).toBe('{}');
  });

  test('should sweep Claude’s caches out of its sign-in folder and keep its account file', async () => {
    const f = await fixture();
    const home = folderOf(f.base, 'work');
    await keepers(home);

    await f.catalog.aroundChild((await f.catalog.entry('work')).resolution as never, async () => {
      await mkdir(join(home, 'sign-in', 'projects', 'p'), { recursive: true });
      await mkdir(join(home, 'sign-in', 'todos'), { recursive: true });
    });

    expect(await names(join(home, 'sign-in'))).toEqual(['.claude.json']);
  });

  test('should do nothing for a login that has no folder yet', async () => {
    const f = await fixture();

    await f.catalog.aroundChild((await f.catalog.entry('team')).resolution as never, async () => undefined);

    expect(await readdir(f.base)).toEqual([]);
  });
});

describe('what the sweep leaves alone', () => {
  test('should not sweep a folder while another child is still running in it', async () => {
    const f = await fixture();
    const home = folderOf(f.base, 'team');
    await keepers(home);
    const resolution = (await f.catalog.entry('team')).resolution as never;
    let release: () => void = () => undefined;
    let wrote: () => void = () => undefined;
    const written = new Promise<void>(resolve => (wrote = resolve));
    const running = f.catalog.aroundChild(resolution, async () => {
      await writeCodexCaches(home, 300);
      const held = new Promise<void>(resolve => (release = resolve));
      wrote();
      await held;
    });
    await written;

    await f.catalog.aroundChild(resolution, async () => undefined);
    expect(await readdir(home)).toContain('.tmp'); // the first child's cache is still under it

    release();
    await running;
    expect(await names(home)).toEqual(KEPT);
  });

  test('should never follow a link: a cache name that is a link stays, and so does what it points at', async () => {
    const f = await fixture();
    const home = folderOf(f.base, 'team');
    await keepers(home);
    const outside = join(f.fyHome, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'precious'), 'do not remove');
    await symlink(outside, join(home, '.tmp'));

    await f.catalog.aroundChild((await f.catalog.entry('team')).resolution as never, async () => undefined);

    expect(await readFile(join(outside, 'precious'), 'utf8')).toBe('do not remove');
    expect(await names(home)).toEqual(['.tmp', ...KEPT]);
  });

  test('should remove only a bounded number of caches a pass, and the next pass finishes', async () => {
    const f = await fixture();
    const home = folderOf(f.base, 'team');
    await keepers(home);
    for (let n = 0; n < 200; n += 1) await writeFile(join(home, `state_${n}.sqlite`), 'db');
    const resolution = (await f.catalog.entry('team')).resolution as never;

    await f.catalog.aroundChild(resolution, async () => undefined);
    const left = (await readdir(home)).filter(name => name.startsWith('state_')).length;
    expect(left).toBe(200 - 2 * 64); // one pass before the child, one after: 64 each

    await f.catalog.aroundChild(resolution, async () => undefined);
    expect((await readdir(home)).filter(name => name.startsWith('state_'))).toEqual([]);
  });

  test('should stop at its time bound instead of running on', async () => {
    let clock = NOW;
    const f = await fixture(() => (clock += 6_000)); // every look at the clock is six seconds later
    const home = folderOf(f.base, 'team');
    await keepers(home);
    await writeFile(join(home, 'installation_id'), 'id');

    await f.catalog.aroundChild((await f.catalog.entry('team')).resolution as never, async () => undefined);

    expect(await readdir(home)).toContain('installation_id');
  });
});

describe('the warning', () => {
  test('should name the folder, its count and what to delete when a login folder holds thousands of cache entries', async () => {
    const f = await fixture();
    const home = folderOf(f.base, 'team');
    await keepers(home);
    await writeCodexCaches(home, 10_000);
    await mkdir(folderOf(f.base, 'quiet'));
    await writeFile(join(f.base, 'quiet', 'auth.json'), '{}');

    const counts = await f.store.folderCounts();
    const found = await loginFoldersCheck(() => f.store.folderCounts()).run();

    const team = counts.find(count => count.id === 'team');
    expect(team?.capped).toBe(true);
    expect(team?.entries).toBe(10_000);
    expect(team?.caches).toEqual(
      [
        '.tmp',
        'installation_id',
        'skills',
        'state_5.sqlite',
        'state_5.sqlite-shm',
        'state_5.sqlite-wal',
        'logs_2.sqlite',
      ].sort(),
    );
    expect(counts.find(count => count.id === 'quiet')?.entries).toBe(1);
    expect(found.state).toBe('warn');
    expect(found.detail).toContain('"team" holds at least 10000 entries');
    expect(found.detail).not.toContain('quiet');
    expect(found.fix).toContain('.tmp');
    expect(found.fix).toContain('never auth.json');
  });

  test('should be ok when every folder holds only its sign-in, and ignore a file or link that is not a folder', async () => {
    const f = await fixture();
    await keepers(folderOf(f.base, 'team'));
    await writeFile(join(f.base, 'stray-file'), 'x');
    await symlink(f.fyHome, join(f.base, 'stray-link'));

    const found = await loginFoldersCheck(() => f.store.folderCounts()).run();

    expect(found.state).toBe('ok');
  });

  test('should stop counting at its time bound', async () => {
    let clock = NOW;
    const f = await fixture(() => (clock += 6_000));
    await keepers(folderOf(f.base, 'team'));

    expect(await f.store.folderCounts()).toEqual([]);
  });

  test('should say "at least" when the time bound stops the walk of a folder part way', async () => {
    let calls = 0;
    const f = await fixture(() => NOW + (++calls > 2 ? 6_000 : 0)); // the folder opens, its first sub-folder does not
    const home = folderOf(f.base, 'team');
    await keepers(home);
    await mkdir(join(home, 'deep', 'inner'), { recursive: true });

    const counts = await f.store.folderCounts();
    const found = await loginFoldersCheck(async () => counts.map(count => ({ ...count, entries: 900 }))).run();

    expect(counts.map(count => [count.id, count.capped])).toEqual([['team', true]]);
    expect(counts[0]?.entries).toBeLessThan(10_000);
    expect(found.detail).toContain('"team" holds at least 900 entries');
  });
});

describe('a folder that cannot be opened', () => {
  test('should be counted as it is and never stop the count of the rest', async () => {
    const f = await fixture();
    const home = folderOf(f.base, 'team');
    await keepers(home);
    await mkdir(join(home, 'locked', 'inner'), { recursive: true });
    await chmod(join(home, 'locked'), 0o000);
    try {
      const counts = await f.store.folderCounts();

      expect(counts.map(count => count.id)).toEqual(['team']);
      expect(counts[0]?.entries).toBeGreaterThanOrEqual(KEPT.length + 1);
      expect(counts[0]?.capped).toBe(true); // a folder it could not open: the count is a floor, so it says "at least"
    } finally {
      await chmod(join(home, 'locked'), 0o700);
    }
  });
});
