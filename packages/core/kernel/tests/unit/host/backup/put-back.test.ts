import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  type Build,
  LAST_PUT_BACK_PATH,
  LastPutBackSchema,
  PUT_BACK_JOURNAL_PATH,
  PUT_BACK_REQUEST_PATH,
} from '../../../../contract/copies.ts';
import { z } from 'zod';
import { defineConfig } from '../../../../contract/define.ts';
import { nodeCopyDisk } from '../../../../host/adapters/copy-disk.ts';
import { copyBeforeStart, readLastBuild, serializeLastBuild } from '../../../../host/backup/before-start.ts';
import type { CopyDisk } from '../../../../host/backup/disk.ts';
import { putBackBeforeStart } from '../../../../host/backup/put-back.ts';
import type { CopySkip, PrivateFormat } from '../../../../manifest/copy-skips.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const SKIPS: readonly CopySkip[] = [
  { place: 'state/logins/credentials', why: 'private' },
  { place: 'state/kernel/identity.json', why: 'private' },
  { place: 'state/access/devices.json', why: 'private' },
  { place: 'state/claude-code/agent-homes', why: 'outside-writer' },
];
const FORMATS: readonly PrivateFormat[] = [{ place: 'state/access/devices.json', format: 1 }];
const OLD: Build = { version: '5.0.0', buildTime: 100, forms: 'forms-a' };
const NEW: Build = { version: '5.0.0', buildTime: 200, forms: 'forms-b' };
const NOW = Date.UTC(2026, 11, 24, 15, 30, 0);
const LATER = NOW + 600_000;

const put = (path: string, text = 'x'): void => {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  writeFileSync(path, text, { mode: 0o600 });
};

/** A database whose newest rows live ONLY in its -wal, as a crash leaves it. */
function walDatabase(path: string, rows: number, base = 0): void {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  const scratch = `${path}.live`;
  const db = new Database(scratch);
  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA wal_autocheckpoint = 0');
  db.run('CREATE TABLE t (n INTEGER)');
  for (let n = 0; n < rows; n += 1) db.run('INSERT INTO t VALUES (?)', [base + n]);
  copyFileSync(scratch, path);
  copyFileSync(`${scratch}-wal`, `${path}-wal`);
  db.close();
  for (const leftover of [scratch, `${scratch}-wal`, `${scratch}-shm`]) rmSync(leftover, { force: true });
}

const rowsOf = (path: string): number[] => {
  const db = new Database(path, { readonly: true });
  try {
    return db
      .query<{ n: number }, []>('SELECT n FROM t ORDER BY n')
      .all()
      .map(row => row.n);
  } finally {
    db.close();
  }
};

const treeOf = (root: string, below = ''): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(`${root}/${below}`).sort()) {
    const path = below === '' ? name : `${below}/${name}`;
    if (statSync(`${root}/${path}`).isDirectory()) out.push(...treeOf(root, path));
    else out.push(`${path}=${statSync(`${root}/${path}`).size}`);
  }
  return out;
};

/** The home as build OLD left it, a copy of it made by build NEW, and what NEW then did to it before it failed. */
async function afterFailedUpdate(): Promise<{ home: string; copy: string }> {
  const root = await mkdtemp(`${tmpdir()}/fy-putback-`);
  roots.push(root);
  const h = `${root}/home`;
  put(`${h}/home.json`, '{"format":1}');
  put(`${h}/config/host.yaml`, 'rights: narrow\n');
  put(`${h}/config/rights.yaml`, 'level: narrow\n');
  put(`${h}/state/mcp/evening.json`, '{"a":"old"}');
  put(`${h}/state/kernel/identity.json`, 'SIGNING-KEY');
  put(`${h}/state/access/devices.json`, '{"format":1,"devices":["phone"]}');
  put(`${h}/state/logins/credentials/c1/token`, 'TOKEN-OLD');
  put(`${h}/state/claude-code/agent-homes/f1/chat.jsonl`, 'chat-old');
  put(`${h}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: OLD, startedAt: 1, servedAt: 2 }));
  walDatabase(`${h}/state/board/board.sqlite`, 25);
  const made = await copyBeforeStart({ home: h, build: NEW, skips: SKIPS, nowMs: NOW, disk: nodeCopyDisk() });
  if (made.kind !== 'copied') throw new Error('no copy was made');
  // what the new build did before it was judged unhealthy
  put(`${h}/state/mcp/evening.json`, '{"a":"new, longer"}');
  put(`${h}/state/mcp/new-store.json`, '{"added":"by the new build"}');
  put(`${h}/state/kernel/identity.json`, 'SIGNING-KEY-ROTATED');
  put(`${h}/state/access/devices.json`, '{"format":1,"devices":["phone","laptop"]}');
  put(`${h}/state/logins/credentials/c1/token`, 'TOKEN-NEW');
  put(`${h}/state/claude-code/agent-homes/f1/chat.jsonl`, 'chat-new-and-longer');
  put(`${h}/config/host.yaml`, 'rights: wide\n');
  put(`${h}/config/rights.yaml`, 'level: wide\n');
  rmSync(`${h}/state/board/board.sqlite`);
  rmSync(`${h}/state/board/board.sqlite-wal`);
  walDatabase(`${h}/state/board/board.sqlite`, 40, 1000);
  put(`${h}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: NEW, startedAt: NOW }));
  return { home: h, copy: made.name };
}

const request = (h: string, copy: string, build: Build = OLD): void =>
  put(`${h}/${PUT_BACK_REQUEST_PATH}`, JSON.stringify({ format: 1, copy, for: build, at: NOW }));

const back = async (h: string, over: Partial<Parameters<typeof putBackBeforeStart>[0]> = {}) => {
  const outcome = await putBackBeforeStart({
    home: h,
    build: OLD,
    skips: SKIPS,
    formats: FORMATS,
    configs: [],
    binary: 'fy',
    nowMs: LATER,
    disk: nodeCopyDisk(),
    sleep: async () => {},
    ...over,
  });
  if (outcome.kind === 'declined' || outcome.kind === 'stopped')
    console.log(`put-back ${outcome.kind}: ${outcome.sentence}`);
  return outcome;
};

describe('the old build puts a copy back before it opens anything', () => {
  test('what the new build wrote is gone, nothing is deleted, private and outside-written files stay as they are', async () => {
    const { home, copy } = await afterFailedUpdate();
    request(home, copy);
    const outcome = await back(home);
    expect(outcome.kind).toBe('done');
    // restored
    expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"old"}');
    expect((await readLastBuild(nodeCopyDisk(), home))?.build).toEqual(OLD);
    // a file the new build added is set aside whole, not deleted, and the old build never sees it
    expect(existsSync(`${home}/state/mcp/new-store.json`)).toBe(false);
    const [aside] = readdirSync(`${home}/backups`).filter(name => name.startsWith('undone-'));
    expect(readFileSync(`${home}/backups/${aside}/state/mcp/new-store.json`, 'utf8')).toBe(
      '{"added":"by the new build"}',
    );
    expect(readFileSync(`${home}/backups/${aside}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');
    // private files and what another program writes: exactly as they were left, never put back, set aside or emptied
    expect(readFileSync(`${home}/state/kernel/identity.json`, 'utf8')).toBe('SIGNING-KEY-ROTATED');
    expect(readFileSync(`${home}/state/access/devices.json`, 'utf8')).toContain('laptop');
    expect(readFileSync(`${home}/state/logins/credentials/c1/token`, 'utf8')).toBe('TOKEN-NEW');
    expect(readFileSync(`${home}/state/claude-code/agent-homes/f1/chat.jsonl`, 'utf8')).toBe('chat-new-and-longer');
    // config/ is left alone: a right narrowed a minute ago does not widen again by itself
    expect(readFileSync(`${home}/config/host.yaml`, 'utf8')).toBe('rights: wide\n');
    // the database came back as one unit: the copy's rows, WAL included, and it passes quick_check
    expect(rowsOf(`${home}/state/board/board.sqlite`)).toEqual(Array.from({ length: 25 }, (_, n) => n));
    expect(await nodeCopyDisk().checkDatabase(`${home}/state/board/board.sqlite`)).toBe('ok');
    // the request and the journal are gone; the result says what happened
    expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(false);
    expect(existsSync(`${home}/${PUT_BACK_JOURNAL_PATH}`)).toBe(false);
    const result = LastPutBackSchema.parse(JSON.parse(readFileSync(`${home}/${LAST_PUT_BACK_PATH}`, 'utf8')));
    expect(result).toMatchObject({ copy, outcome: 'done' });
    expect(result.aside).toBe(aside);
    // the copy itself is kept
    expect(existsSync(`${home}/backups/${copy}/copy.json`)).toBe(true);
    // no request now: nothing happens
    expect((await back(home)).kind).toBe('nothing');
  });

  test('a database goes back as ONE unit: a -wal and -shm the copy never had are set aside with the main file', async () => {
    const { home, copy } = await afterFailedUpdate();
    // the copy of the board has no -wal at all (it was checkpointed into the main file): the new build then wrote rows into a live -wal
    const board = `${home}/backups/${copy}/state/board/board.sqlite`;
    const checkpointed = new Database(board);
    checkpointed.run('PRAGMA wal_checkpoint(TRUNCATE)');
    checkpointed.close();
    for (const sidecar of ['-wal', '-shm']) rmSync(`${board}${sidecar}`, { force: true });
    const list = JSON.parse(readFileSync(`${home}/backups/${copy}/copy.json`, 'utf8'));
    list.files = list.files.filter((file: { path: string }) => !/-(wal|shm)$/u.test(file.path));
    for (const file of list.files) if (file.path === 'state/board/board.sqlite') file.size = statSync(board).size;
    writeFileSync(`${home}/backups/${copy}/copy.json`, JSON.stringify(list));
    expect(existsSync(`${home}/state/board/board.sqlite-wal`)).toBe(true);
    request(home, copy);
    expect((await back(home)).kind).toBe('done');
    expect(existsSync(`${home}/state/board/board.sqlite-wal`)).toBe(false);
    expect(existsSync(`${home}/state/board/board.sqlite-shm`)).toBe(false);
    const [aside] = readdirSync(`${home}/backups`).filter(name => name.startsWith('undone-'));
    expect(existsSync(`${home}/backups/${aside}/state/board/board.sqlite-wal`)).toBe(true);
    expect(rowsOf(`${home}/state/board/board.sqlite`)).toEqual(Array.from({ length: 25 }, (_, n) => n));
    expect(await nodeCopyDisk().checkDatabase(`${home}/state/board/board.sqlite`)).toBe('ok');
  });
});

describe('a put-back that dies halfway is finished by the next start', () => {
  test('a crash after some files: the first start refuses, the next one finishes, and the home equals an uninterrupted one', async () => {
    const whole = await afterFailedUpdate();
    request(whole.home, whole.copy);
    expect((await back(whole.home)).kind).toBe('done');

    const { home, copy } = await afterFailedUpdate();
    request(home, copy);
    let renames = 0;
    const dying: CopyDisk = {
      ...nodeCopyDisk(),
      async rename(from, to) {
        renames += 1;
        if (renames === 4) throw Object.assign(new Error('killed'), { code: 'EIO' });
        await nodeCopyDisk().rename(from, to);
      },
    };
    const first = await back(home, { disk: dying });
    expect(first.kind).toBe('stopped');
    expect(existsSync(`${home}/${PUT_BACK_JOURNAL_PATH}`)).toBe(true);
    expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(true);
    const second = await back(home);
    expect(second.kind).toBe('done');
    expect(existsSync(`${home}/${PUT_BACK_JOURNAL_PATH}`)).toBe(false);
    expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(false);
    const strip = (tree: string[]): string[] => tree.filter(line => !/^backups\/(\d|undone|last-put)/u.test(line));
    expect(strip(treeOf(home))).toEqual(strip(treeOf(whole.home)));
    expect(rowsOf(`${home}/state/board/board.sqlite`)).toEqual(rowsOf(`${whole.home}/state/board/board.sqlite`));
    const [aside] = readdirSync(`${home}/backups`).filter(name => name.startsWith('undone-'));
    expect(readFileSync(`${home}/backups/${aside}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');
  });

  test("a step run a second time never trades the new build's file in the aside folder for the restored one", async () => {
    const { home, copy } = await afterFailedUpdate();
    request(home, copy);
    // every step runs, then the last note of progress dies: nothing says any step is done, so the next start runs them all again
    let journalWrites = 0;
    const lagging: CopyDisk = {
      ...nodeCopyDisk(),
      async writeAtomic(path, text, mode) {
        if (path.endsWith('put-back-progress.json')) {
          journalWrites += 1;
          if (journalWrites === 1) throw Object.assign(new Error('killed'), { code: 'EIO' });
        }
        await nodeCopyDisk().writeAtomic(path, text, mode);
      },
    };
    expect((await back(home, { disk: lagging })).kind).toBe('stopped');
    expect(existsSync(`${home}/backups/put-back-progress.json`)).toBe(false);
    expect((await back(home)).kind).toBe('done');
    expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"old"}');
    const [aside] = readdirSync(`${home}/backups`).filter(name => name.startsWith('undone-'));
    expect(readFileSync(`${home}/backups/${aside}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');
    expect(rowsOf(`${home}/state/board/board.sqlite`)).toEqual(Array.from({ length: 25 }, (_, n) => n));
  });
});

describe('a put-back that cannot be done changes nothing', () => {
  test('a private file a newer build wrote in a form this build cannot read stops it, names the file, and moves nothing', async () => {
    const { home, copy } = await afterFailedUpdate();
    put(`${home}/state/access/devices.json`, '{"format":9,"devices":["phone","laptop"]}');
    request(home, copy);
    const before = treeOf(home).filter(line => !line.startsWith('backups/put-back-request'));
    const outcome = await back(home);
    expect(outcome.kind).toBe('stopped');
    if (outcome.kind === 'stopped') {
      expect(outcome.sentence).toContain('state/access/devices.json');
      expect(outcome.sentence).toContain('Nothing was changed');
    }
    const after = treeOf(home).filter(line => !/^backups\/(put-back-request|last-put-back)/u.test(line));
    expect(after).toEqual(before);
    expect(readFileSync(`${home}/state/access/devices.json`, 'utf8')).toContain('"format":9');
    expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');
    // a stop keeps the request: the old build must not serve on what the new one touched without a word
    expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(true);
    expect(LastPutBackSchema.parse(JSON.parse(readFileSync(`${home}/${LAST_PUT_BACK_PATH}`, 'utf8'))).outcome).toBe(
      'stopped',
    );
  });

  test('a copy made from another build, a request for another build, or a copy that is not whole is declined and the start goes on', async () => {
    const other = await afterFailedUpdate();
    request(other.home, other.copy, { ...OLD, buildTime: 999 });
    expect((await back(other.home)).kind).toBe('declined');
    expect(existsSync(`${other.home}/${PUT_BACK_REQUEST_PATH}`)).toBe(false);
    expect(readFileSync(`${other.home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');

    const wrongFrom = await afterFailedUpdate();
    request(wrongFrom.home, wrongFrom.copy);
    const outcome = await back(wrongFrom.home, { build: { ...OLD, buildTime: 101 } });
    expect(outcome.kind).toBe('declined');

    const broken = await afterFailedUpdate();
    rmSync(`${broken.home}/backups/${broken.copy}/state/mcp/evening.json`);
    request(broken.home, broken.copy);
    const verdict = await back(broken.home);
    expect(verdict.kind).toBe('declined');
    if (verdict.kind === 'declined') expect(verdict.sentence).toContain('not whole');
    expect(readFileSync(`${broken.home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');
  });

  test('a database another program holds open is named with its process id and nothing moves', async () => {
    const { home, copy } = await afterFailedUpdate();
    request(home, copy);
    const disk: CopyDisk = {
      ...nodeCopyDisk(),
      heldOpen: async paths => [
        { path: paths.find(path => path.endsWith('board.sqlite')) as string, pid: 4242, program: 'worker' },
      ],
    };
    const outcome = await back(home, { disk });
    expect(outcome.kind).toBe('stopped');
    if (outcome.kind === 'stopped')
      expect(outcome.sentence).toContain('worker (process 4242) has state/board/board.sqlite open');
    expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');
    expect(existsSync(`${home}/${PUT_BACK_JOURNAL_PATH}`)).toBe(false);
    // the sentence says "end that program, then start again": the request is still there, so that is all it takes
    expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(true);
    const next = await back(home);
    expect(next.kind).toBe('done');
    expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"old"}');
  });

  test('every stop that tells the person to start again keeps the request, so the next start does what was asked', async () => {
    for (const reason of ['read', 'room'] as const) {
      const { home, copy } = await afterFailedUpdate();
      request(home, copy);
      const real = nodeCopyDisk();
      const failing: CopyDisk =
        reason === 'read'
          ? {
              ...real,
              walk: async root => {
                if (!root.endsWith('/state')) return await real.walk(root);
                throw Object.assign(new Error('gone'), { code: 'EIO' });
              },
            }
          : { ...real, freeBytes: async () => 1_000 };
      const first = await back(home, { disk: failing });
      expect(first.kind).toBe('stopped');
      expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(true);
      expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');
      const second = await back(home);
      expect(second.kind).toBe('done');
      expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"old"}');
    }
  });

  test('a stop that stays (a newer form) keeps the request too, and starting the newer build ends it without touching the data', async () => {
    const { home, copy } = await afterFailedUpdate();
    put(`${home}/state/access/devices.json`, '{"format":9,"devices":["phone"]}');
    request(home, copy);
    expect((await back(home)).kind).toBe('stopped');
    // the old build stops again, however often it is started
    expect((await back(home)).kind).toBe('stopped');
    const before = treeOf(home).filter(line => !line.startsWith('backups/'));
    const newer = await back(home, { build: NEW });
    expect(newer.kind).toBe('declined');
    expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(false);
    expect(treeOf(home).filter(line => !line.startsWith('backups/'))).toEqual(before);
  });
});

const RIGHTS = defineConfig({
  file: 'rights.yaml',
  schema: z.strictObject({ level: z.enum(['narrow']) }),
  axis: 'configure',
  loosens: () => [],
});

describe('what this build cannot read of what a newer build left is told before anything moves', () => {
  test('a configuration file this build refuses and that differs from the copy stops it, by name, with the older one in the copy', async () => {
    const { home, copy } = await afterFailedUpdate();
    request(home, copy);
    const outcome = await back(home, { configs: [{ id: 'access', config: [RIGHTS] }] });
    expect(outcome.kind).toBe('stopped');
    if (outcome.kind === 'stopped') {
      expect(outcome.sentence).toContain('config/rights.yaml');
      expect(outcome.sentence).toContain(`backups/${copy}/config`);
      expect(outcome.sentence).toContain('Start the newer Ferretry again');
    }
    expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');
    expect(readFileSync(`${home}/config/rights.yaml`, 'utf8')).toBe('level: wide\n');
  });

  test('a configuration file this build refuses but that is exactly what the copy holds does not stop it', async () => {
    const { home, copy } = await afterFailedUpdate();
    writeFileSync(`${home}/config/rights.yaml`, 'level: wide\n');
    writeFileSync(`${home}/backups/${copy}/config/rights.yaml`, 'level: wide\n');
    const list = JSON.parse(readFileSync(`${home}/backups/${copy}/copy.json`, 'utf8'));
    for (const file of list.files) if (file.path === 'config/rights.yaml') file.size = 'level: wide\n'.length;
    writeFileSync(`${home}/backups/${copy}/copy.json`, JSON.stringify(list));
    request(home, copy);
    expect((await back(home, { configs: [{ id: 'access', config: [RIGHTS] }] })).kind).toBe('done');
    // and config/ is still left alone
    expect(readFileSync(`${home}/config/host.yaml`, 'utf8')).toBe('rights: wide\n');
  });
});

describe('a name in the request or the journal is input', () => {
  test('a copy that is not one plain name is declined and nothing moves', async () => {
    const { home, copy } = await afterFailedUpdate();
    for (const bad of ['../state', `${copy}/../..`, '/etc', 'a b', '..']) {
      put(`${home}/${PUT_BACK_REQUEST_PATH}`, JSON.stringify({ format: 1, copy: bad, for: OLD, at: NOW }));
      expect((await back(home)).kind).toBe('declined');
      expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');
      expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(false);
    }
  });

  test('a copy that is a link to a folder is declined, however whole the folder behind it is', async () => {
    const { home, copy } = await afterFailedUpdate();
    const link = `20261224T160000Z-5.0.0-100`;
    await symlink(`${home}/backups/${copy}`, `${home}/backups/${link}`);
    request(home, link);
    const outcome = await back(home);
    expect(outcome.kind).toBe('declined');
    expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"new, longer"}');
  });

  test('a journal that names a file outside state/, a path with .., or another folder is refused and moves nothing', async () => {
    const { home, copy } = await afterFailedUpdate();
    for (const step of [
      { do: 'restore', path: 'config/host.yaml' },
      { do: 'aside', path: 'state/../config/host.yaml' },
      { do: 'aside', path: '/etc/passwd' },
    ]) {
      put(
        `${home}/${PUT_BACK_JOURNAL_PATH}`,
        JSON.stringify({ format: 1, copy, at: NOW, aside: 'undone-20261224T153000Z', steps: [step] }),
      );
      const outcome = await back(home);
      expect(outcome.kind).toBe('stopped');
      expect(readFileSync(`${home}/config/host.yaml`, 'utf8')).toBe('rights: wide\n');
      expect(existsSync(`${home}/backups/undone-20261224T153000Z`)).toBe(false);
    }
    put(
      `${home}/${PUT_BACK_JOURNAL_PATH}`,
      JSON.stringify({ format: 1, copy: '../x', at: NOW, aside: '../../x', steps: [] }),
    );
    expect((await back(home)).kind).toBe('stopped');
  });

  test('a journal for a copy that is gone is refused with the one thing to do', async () => {
    const { home, copy } = await afterFailedUpdate();
    request(home, copy);
    let renames = 0;
    const dying: CopyDisk = {
      ...nodeCopyDisk(),
      async rename(from, to) {
        renames += 1;
        if (renames === 2) throw Object.assign(new Error('killed'), { code: 'EIO' });
        await nodeCopyDisk().rename(from, to);
      },
    };
    expect((await back(home, { disk: dying })).kind).toBe('stopped');
    rmSync(`${home}/backups/${copy}`, { recursive: true, force: true });
    const outcome = await back(home);
    expect(outcome.kind).toBe('stopped');
    if (outcome.kind === 'stopped') expect(outcome.sentence).toContain('Start the newer Ferretry again');
  });
});

describe('death at every step ends whole, never half', () => {
  /** A home with a few files, and the same disk that dies once at the k-th thing it is asked to change. */
  async function small(): Promise<{ home: string; copy: string }> {
    const root = await mkdtemp(`${tmpdir()}/fy-putback-`);
    roots.push(root);
    const h = `${root}/home`;
    put(`${h}/home.json`, '{"format":1}');
    put(`${h}/state/mcp/a.json`, 'old-a');
    put(`${h}/state/mcp/b.json`, 'old-b');
    put(`${h}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: OLD, startedAt: 1, servedAt: 2 }));
    const made = await copyBeforeStart({ home: h, build: NEW, skips: SKIPS, nowMs: NOW, disk: nodeCopyDisk() });
    if (made.kind !== 'copied') throw new Error('no copy');
    put(`${h}/state/mcp/a.json`, 'new-a, longer');
    put(`${h}/state/mcp/c.json`, 'new-c');
    put(`${h}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: NEW, startedAt: NOW }));
    request(h, made.name);
    return { home: h, copy: made.name };
  }

  const dyingAt = (k: number): { disk: CopyDisk; fired: () => boolean } => {
    let count = 0;
    let fired = false;
    const real = nodeCopyDisk();
    const hit = (): void => {
      count += 1;
      if (count === k) {
        fired = true;
        throw Object.assign(new Error('killed'), { code: 'EIO' });
      }
    };
    return {
      fired: () => fired,
      disk: {
        ...real,
        rename: async (from, to) => (hit(), await real.rename(from, to)),
        copyFile: async (from, to, mode) => (hit(), await real.copyFile(from, to, mode)),
        writeAtomic: async (path, text, mode) => (hit(), await real.writeAtomic(path, text, mode)),
        removeTree: async path => (hit(), await real.removeTree(path)),
        mkdirp: async (path, mode) => (hit(), await real.mkdirp(path, mode)),
      },
    };
  };

  test('whichever change dies, the next start finishes the put-back and the home equals an uninterrupted one', async () => {
    const whole = await small();
    expect((await back(whole.home)).kind).toBe('done');
    const expected = treeOf(whole.home).filter(line => !/^backups\/(\d|undone|last-put)/u.test(line));
    let deaths = 0;
    for (let k = 1; k < 200; k += 1) {
      const { home } = await small();
      const dying = dyingAt(k);
      const first = await back(home, { disk: dying.disk });
      if (!dying.fired()) {
        expect(first.kind).toBe('done');
        break;
      }
      deaths += 1;
      // never half: the first start did not serve (a refusal), or it declined before anything moved, or only the note of what
      // was done (a result record nobody reads for the way back) was lost and everything is back
      expect(['stopped', 'declined', 'done']).toContain(first.kind);
      const second = await back(home);
      expect(['done', 'declined', 'nothing']).toContain(second.kind);
      if (first.kind === 'done') expect(second.kind).toBe('nothing');
      if (first.kind === 'done')
        expect(treeOf(home).filter(line => !/^backups\/(\d|undone|last-put)/u.test(line))).toEqual(expected);
      if (second.kind === 'declined') {
        // it died before the journal existed: nothing had moved, and the request is gone with its reason in the result
        expect(readFileSync(`${home}/state/mcp/a.json`, 'utf8')).toBe('new-a, longer');
      } else if (second.kind === 'done') {
        expect(treeOf(home).filter(line => !/^backups\/(\d|undone|last-put)/u.test(line))).toEqual(expected);
        expect(existsSync(`${home}/${PUT_BACK_JOURNAL_PATH}`)).toBe(false);
        expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(false);
        const [aside] = readdirSync(`${home}/backups`).filter(name => name.startsWith('undone-'));
        expect(readFileSync(`${home}/backups/${aside}/state/mcp/a.json`, 'utf8')).toBe('new-a, longer');
        expect(readFileSync(`${home}/backups/${aside}/state/mcp/c.json`, 'utf8')).toBe('new-c');
      }
    }
    expect(deaths).toBeGreaterThan(5);
  });
});

describe('the room is counted before the first move, and what is moved is made durable in the order the journal promises', () => {
  test('no room for the files it would write: stopped before anything moves, with the sentence of a copy, then done once there is room', async () => {
    const { home, copy } = await afterFailedUpdate();
    request(home, copy);
    const before = treeOf(home).filter(line => !/^backups\/(put-back-request|last-put-back)/u.test(line));
    const outcome = await back(home, { disk: { ...nodeCopyDisk(), freeBytes: async () => 10_000_000 } });
    expect(outcome.kind).toBe('stopped');
    if (outcome.kind === 'stopped') {
      expect(outcome.sentence).toMatch(
        /needs \d+ MB free to put your copy of your data back and there is 10 MB\. Free \d+ MB or more, then start Ferretry again\. Nothing was changed\./u,
      );
    }
    expect(treeOf(home).filter(line => !/^backups\/(put-back-request|last-put-back)/u.test(line))).toEqual(before);
    expect(existsSync(`${home}/${PUT_BACK_JOURNAL_PATH}`)).toBe(false);
    expect((await back(home)).kind).toBe('done');
  });

  /** A home with many files the new build changed, so the journal is written more than once. */
  async function many(count: number): Promise<{ home: string; copy: string }> {
    const root = await mkdtemp(`${tmpdir()}/fy-putback-`);
    roots.push(root);
    const h = `${root}/home`;
    put(`${h}/home.json`, '{"format":1}');
    for (let n = 0; n < count; n += 1) put(`${h}/state/mcp/dir${n % 3}/f${n}.json`, `old-${n}`);
    put(`${h}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: OLD, startedAt: 1, servedAt: 2 }));
    const made = await copyBeforeStart({ home: h, build: NEW, skips: SKIPS, nowMs: NOW, disk: nodeCopyDisk() });
    if (made.kind !== 'copied') throw new Error('no copy');
    for (let n = 0; n < count; n += 1) put(`${h}/state/mcp/dir${n % 3}/f${n}.json`, `new-${n}-longer`);
    put(`${h}/state/mcp/dir4/added.json`, 'added');
    put(`${h}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: NEW, startedAt: NOW }));
    request(h, made.name);
    return { home: h, copy: made.name };
  }

  test('every folder a rename changed is synced BEFORE each journal write and before the end, and backups/ after the journal is gone', async () => {
    const { home } = await many(30);
    const real = nodeCopyDisk();
    const log: string[] = [];
    const folderOf = (p: string): string => p.slice(0, p.lastIndexOf('/'));
    const recording: CopyDisk = {
      ...real,
      rename: async (from, to) => (
        await real.rename(from, to), void log.push(`rename ${folderOf(from)} ${folderOf(to)}`)
      ),
      syncFolder: async path => (await real.syncFolder(path), void log.push(`sync ${path}`)),
      writeAtomic: async (path, text, mode) => (
        await real.writeAtomic(path, text, mode),
        void log.push(path.endsWith(PUT_BACK_JOURNAL_PATH) ? 'journal' : 'other')
      ),
      removeTree: async path => (await real.removeTree(path), void log.push(`remove ${path.slice(home.length + 1)}`)),
    };
    expect((await back(home, { disk: recording })).kind).toBe('done');
    // each journal write comes after a sync of every folder a rename touched since the one before
    let pending = new Set<string>();
    let journals = 0;
    for (const line of log) {
      if (line.startsWith('rename ')) for (const folder of line.split(' ').slice(1)) pending.add(folder);
      else if (line.startsWith('sync ')) pending.delete(line.slice(5));
      else if (line === 'journal') {
        journals += 1;
        expect([...pending]).toEqual([]);
        pending = new Set();
      }
    }
    expect(journals).toBeGreaterThan(2);
    // the end: the journal's removal is followed by a sync of backups/
    const gone = log.lastIndexOf(`remove ${PUT_BACK_JOURNAL_PATH}`);
    expect(gone).toBeGreaterThan(-1);
    expect(log.slice(gone)).toContain(`sync ${home}/backups`);
  });
});

describe('what a restart skips as done is made durable like what it did', () => {
  test('a set-aside that was already done is skipped, and its folders are synced before the next note of progress', async () => {
    const { home, copy } = await afterFailedUpdate();
    request(home, copy);
    let renames = 0;
    const dying: CopyDisk = {
      ...nodeCopyDisk(),
      async rename(from, to) {
        renames += 1;
        if (renames === 3) throw Object.assign(new Error('killed'), { code: 'EIO' });
        await nodeCopyDisk().rename(from, to);
      },
    };
    expect((await back(home, { disk: dying })).kind).toBe('stopped');
    // the folders that already hold a set-aside file: the renames behind them may be only in memory when the computer dies
    const [aside] = readdirSync(`${home}/backups`).filter(name => name.startsWith('undone-'));
    const folders = (below: string): string[] =>
      readdirSync(below, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .flatMap(entry => [`${below}/${entry.name}`, ...folders(`${below}/${entry.name}`)]);
    const done = [`${home}/backups/${aside}`, ...folders(`${home}/backups/${aside}`)];
    expect(done.length).toBeGreaterThan(1);
    const real = nodeCopyDisk();
    const log: string[] = [];
    const recording: CopyDisk = {
      ...real,
      syncFolder: async path => (await real.syncFolder(path), void log.push(`sync ${path}`)),
      writeAtomic: async (path, text, mode) => (
        await real.writeAtomic(path, text, mode),
        void log.push(path.endsWith('put-back-progress.json') ? 'progress' : 'other')
      ),
    };
    expect((await back(home, { disk: recording })).kind).toBe('done');
    const before = log.slice(0, log.indexOf('progress'));
    for (const folder of done) expect(before).toContain(`sync ${folder}`);
  });

  test('the many steps are written once and only a small note of progress is written again, about a hundred times at most', async () => {
    const root = await mkdtemp(`${tmpdir()}/fy-putback-`);
    roots.push(root);
    const h = `${root}/home`;
    put(`${h}/home.json`, '{"format":1}');
    for (let n = 0; n < 400; n += 1) put(`${h}/state/mcp/d${n % 8}/f${n}.json`, `old-${n}`);
    put(`${h}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: OLD, startedAt: 1, servedAt: 2 }));
    const made = await copyBeforeStart({ home: h, build: NEW, skips: SKIPS, nowMs: NOW, disk: nodeCopyDisk() });
    if (made.kind !== 'copied') throw new Error('no copy');
    for (let n = 0; n < 400; n += 1) put(`${h}/state/mcp/d${n % 8}/f${n}.json`, `new-${n}-longer`);
    put(`${h}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: NEW, startedAt: NOW }));
    request(h, made.name);
    const real = nodeCopyDisk();
    const written: { path: string; bytes: number }[] = [];
    const counting: CopyDisk = {
      ...real,
      writeAtomic: async (path, text, mode) => (
        await real.writeAtomic(path, text, mode),
        void written.push({ path: path.slice(h.length + 1), bytes: text.length })
      ),
    };
    expect((await back(h, { disk: counting })).kind).toBe('done');
    const journal = written.filter(one => one.path === PUT_BACK_JOURNAL_PATH);
    const progress = written.filter(one => one.path === 'backups/put-back-progress.json');
    expect(journal).toHaveLength(1);
    expect(progress.length).toBeGreaterThan(5);
    expect(progress.length).toBeLessThanOrEqual(101);
    // 800 steps (400 set-asides, 400 restores) are in the one journal; each later write is a few bytes
    expect(Math.max(...progress.map(one => one.bytes))).toBeLessThan(60);
    expect(journal[0]?.bytes).toBeGreaterThan(40_000);
  });
});

describe('a put-back under way is finished by the build it was made for, and a newer build says which', () => {
  test('the newer build that finds a journal names the version that can finish it and moves nothing', async () => {
    const { home, copy } = await afterFailedUpdate();
    request(home, copy);
    let renames = 0;
    const dying: CopyDisk = {
      ...nodeCopyDisk(),
      async rename(from, to) {
        renames += 1;
        if (renames === 3) throw Object.assign(new Error('killed'), { code: 'EIO' });
        await nodeCopyDisk().rename(from, to);
      },
    };
    expect((await back(home, { disk: dying })).kind).toBe('stopped');
    expect(existsSync(`${home}/${PUT_BACK_JOURNAL_PATH}`)).toBe(true);
    const before = treeOf(home);
    const newer = await back(home, { build: { version: '5.1.0', buildTime: 300, forms: 'forms-c' } });
    expect(newer.kind).toBe('stopped');
    if (newer.kind === 'stopped') {
      expect(newer.sentence).toContain('only Ferretry 5.0.0 can finish it');
      expect(newer.sentence).toContain('Start Ferretry 5.0.0 again');
      expect(newer.sentence).not.toContain('Start the newer Ferretry');
    }
    expect(treeOf(home)).toEqual(before);
    // and the build it was made for finishes it
    expect((await back(home)).kind).toBe('done');
    expect(readFileSync(`${home}/state/mcp/evening.json`, 'utf8')).toBe('{"a":"old"}');
  });
});
