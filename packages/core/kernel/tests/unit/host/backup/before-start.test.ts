import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  copyBeforeStart,
  markServedAndPrune,
  readLastBuild,
  recordFor,
  serializeLastBuild,
} from '../../../../host/backup/before-start.ts';
import type { CopyDisk } from '../../../../host/backup/disk.ts';
import { COPY_LIST_NAME, type Build, CopyListSchema } from '../../../../host/backup/records.ts';
import { nodeCopyDisk } from '../../../../host/adapters/copy-disk.ts';
import type { CopySkip } from '../../../../manifest/copy-skips.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const SKIPS: readonly CopySkip[] = [
  { place: 'state/logins/credentials', why: 'private' },
  { place: 'state/kernel/identity.json', why: 'private' },
  { place: 'state/claude-code/agent-homes', why: 'outside-writer' },
  { place: 'state/ferrets/conversation-leases', why: 'outside-writer' },
];
const OLD: Build = { version: '5.0.0', buildTime: 100, forms: 'forms-a' };
const NEW: Build = { version: '5.0.0', buildTime: 200, forms: 'forms-b' };
const NOW = Date.UTC(2026, 11, 24, 15, 30, 0);

const put = (path: string, text = 'x'): void => {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  writeFileSync(path, text, { mode: 0o600 });
};

/** A database whose newest rows live ONLY in its -wal: the main file and the -wal as a crash leaves them. */
function walDatabase(path: string, rows: number): void {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  const scratch = `${path}.live`;
  const db = new Database(scratch);
  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA wal_autocheckpoint = 0');
  db.run('CREATE TABLE t (n INTEGER)');
  for (let n = 0; n < rows; n += 1) db.run('INSERT INTO t VALUES (?)', [n]);
  copyFileSync(scratch, path);
  copyFileSync(`${scratch}-wal`, `${path}-wal`);
  db.close();
  for (const leftover of [scratch, `${scratch}-wal`, `${scratch}-shm`]) rmSync(leftover, { force: true });
}

const countRows = (path: string): number => {
  const db = new Database(path, { readonly: true });
  try {
    return (db.query<{ c: number }, []>('SELECT count(*) AS c FROM t').get() as { c: number }).c;
  } finally {
    db.close();
  }
};

async function home(): Promise<string> {
  const root = await mkdtemp(`${tmpdir()}/fy-copy-`);
  roots.push(root);
  const h = `${root}/home`;
  put(`${h}/home.json`, '{"format":1}');
  put(`${h}/config/host.yaml`, 'name: box\n');
  put(`${h}/state/mcp/evening.json`, '{"a":1}');
  put(`${h}/state/kernel/identity.json`, 'SIGNING-KEY');
  put(`${h}/state/logins/credentials/c1/token`, 'TOKEN');
  put(`${h}/state/claude-code/agent-homes/f1/chat.jsonl`, 'chat');
  put(`${h}/state/ferrets/conversation-leases/claude/c.lease`, 'lease');
  walDatabase(`${h}/state/board/board.sqlite`, 25);
  return h;
}

const run = (h: string, build: Build, disk: CopyDisk = nodeCopyDisk(), nowMs = NOW) =>
  copyBeforeStart({ home: h, build, skips: SKIPS, nowMs, disk });
const backupsOf = (h: string): string[] => (existsSync(`${h}/backups`) ? readdirSync(`${h}/backups`) : []);
const record = (h: string, build: Build, served = false): void =>
  put(
    `${h}/state/kernel/last-build.json`,
    serializeLastBuild({ format: 1, build, startedAt: 1, ...(served ? { servedAt: 2 } : {}) }),
  );
const withDisk = (over: Partial<CopyDisk>): CopyDisk => ({ ...nodeCopyDisk(), ...over });

describe('a new build copies the home before it opens it', () => {
  test('a home that is not there yet has nothing to copy', async () => {
    const root = await mkdtemp(`${tmpdir()}/fy-copy-`);
    roots.push(root);
    expect(await run(`${root}/none`, NEW)).toEqual({ kind: 'nothing' });
    expect(existsSync(`${root}/none`)).toBe(false);
  });

  test('the same build makes no copy', async () => {
    const h = await home();
    record(h, NEW);
    expect(await run(h, NEW)).toEqual({ kind: 'nothing' });
    expect(backupsOf(h)).toEqual([]);
  });

  test('another build copies state, config and home.json, leaves out the named places, and says what it left out', async () => {
    const h = await home();
    record(h, OLD, true);
    const outcome = await run(h, NEW);
    expect(outcome.kind).toBe('copied');
    const [name] = backupsOf(h);
    expect(backupsOf(h)).toHaveLength(1);
    expect(name).toMatch(/^20261224T153000Z-5\.0\.0-100$/u);
    const copy = `${h}/backups/${name}`;
    // what is in it, with the files' own contents
    expect(readFileSync(`${copy}/config/host.yaml`, 'utf8')).toBe('name: box\n');
    expect(readFileSync(`${copy}/state/mcp/evening.json`, 'utf8')).toBe('{"a":1}');
    expect(existsSync(`${copy}/home.json`)).toBe(true);
    // what is not: sign-ins, identity, a harness's home, the leases written with no daemon
    expect(existsSync(`${copy}/state/logins/credentials`)).toBe(false);
    expect(existsSync(`${copy}/state/kernel/identity.json`)).toBe(false);
    expect(existsSync(`${copy}/state/claude-code/agent-homes`)).toBe(false);
    expect(existsSync(`${copy}/state/ferrets/conversation-leases`)).toBe(false);
    // the copy's own list
    const list = CopyListSchema.parse(JSON.parse(readFileSync(`${copy}/${COPY_LIST_NAME}`, 'utf8')));
    expect(list.from).toEqual(OLD);
    expect(list.fromServed).toBe(true);
    expect(list.to).toEqual(NEW);
    expect(list.files.map(file => file.path)).toContain('state/board/board.sqlite-wal');
    expect(list.files.map(file => file.path)).not.toContain('state/logins/credentials/c1/token');
    expect(list.skipped.map(entry => entry.path).sort()).toEqual([
      'state/claude-code/agent-homes',
      'state/ferrets/conversation-leases',
      'state/kernel/identity.json',
      'state/logins/credentials',
    ]);
    expect(list.rules).toEqual(SKIPS.map(skip => ({ place: skip.place, why: skip.why })));
    // the copy must hold no secret anywhere, by content as well as by name
    for (const entry of readdirSync(copy, { recursive: true, encoding: 'utf8' })) {
      const full = `${copy}/${entry}`;
      if (statSync(full).isFile()) expect(readFileSync(full, 'utf8')).not.toContain('SIGNING-KEY');
    }
  });

  test('folders are 0700 and files 0600, whatever the umask', async () => {
    const h = await home();
    const before = process.umask(0o000);
    try {
      await run(h, NEW);
    } finally {
      process.umask(before);
    }
    const copy = `${h}/backups/${backupsOf(h)[0]}`;
    expect(statSync(`${h}/backups`).mode & 0o777).toBe(0o700);
    for (const entry of ['', 'state', 'state/board', 'config'])
      expect(statSync(`${copy}/${entry}`).mode & 0o777).toBe(0o700);
    for (const entry of ['home.json', 'config/host.yaml', 'state/board/board.sqlite', COPY_LIST_NAME])
      expect(statSync(`${copy}/${entry}`).mode & 0o777).toBe(0o600);
  });

  test('a database goes with its -wal as it lies: rows only the -wal holds are in the copy', async () => {
    const h = await home();
    await run(h, NEW);
    const copy = `${h}/backups/${backupsOf(h)[0]}/state/board`;
    expect(statSync(`${copy}/board.sqlite-wal`).size).toBeGreaterThan(0);
    expect(countRows(`${copy}/board.sqlite`)).toBe(25);
    // and the source is exactly as it was
    expect(countRows(`${h}/state/board/board.sqlite`)).toBe(25);
  });

  test('a home with data and no record is another build: it is copied, with no "from"', async () => {
    const h = await home();
    const outcome = await run(h, NEW);
    expect(outcome.kind).toBe('copied');
    const list = CopyListSchema.parse(
      JSON.parse(readFileSync(`${h}/backups/${backupsOf(h)[0]}/${COPY_LIST_NAME}`, 'utf8')),
    );
    expect(list.from).toBeUndefined();
    expect(list.fromServed).toBe(false);
    expect(backupsOf(h)[0]).toMatch(/-none-0$/u);
  });

  test('a link in the home is never followed or copied', async () => {
    const h = await home();
    put(`${h}/outside.txt`, 'OUTSIDE');
    symlinkSync(`${h}/outside.txt`, `${h}/state/mcp/link.txt`);
    await run(h, NEW);
    const copy = `${h}/backups/${backupsOf(h)[0]}`;
    expect(existsSync(`${copy}/state/mcp/link.txt`)).toBe(false);
    const list = CopyListSchema.parse(JSON.parse(readFileSync(`${copy}/${COPY_LIST_NAME}`, 'utf8')));
    expect(list.skipped).toContainEqual({ path: 'state/mcp/link.txt', why: 'not-a-file' });
  });
});

describe('a copy is only ever of the home as it lies now', () => {
  test('the record of the new build goes down with the copy, so a start that dies after it copies nothing more', async () => {
    const h = await home();
    record(h, OLD);
    const first = await run(h, NEW);
    const second = await run(h, NEW, nodeCopyDisk(), NOW + 60_000);
    expect(first.kind).toBe('copied');
    expect(second).toEqual({ kind: 'nothing' });
    expect(backupsOf(h)).toHaveLength(1);
    expect((await readLastBuild(nodeCopyDisk(), h))?.build).toEqual(NEW);
  });

  test('a record that cannot be written takes its copy away again, and says nothing was changed', async () => {
    const h = await home();
    record(h, OLD, true);
    const noRecord = withDisk({
      async writeAtomic() {
        throw Object.assign(new Error('dead'), { code: 'EIO' });
      },
    });
    const dead = await run(h, NEW, noRecord);
    expect(dead.kind).toBe('refused');
    if (dead.kind === 'refused') {
      expect(dead.sentence).toContain('could not record which build is starting');
      expect(dead.sentence).toContain('Nothing was changed');
    }
    // a supervisor that restarts a refused start must not fill the disk one copy at a time
    for (let again = 1; again <= 3; again += 1) await run(h, NEW, noRecord, NOW + again * 60_000);
    expect(backupsOf(h)).toEqual([]);
    expect((await readLastBuild(nodeCopyDisk(), h))?.build).toEqual(OLD);
  });

  /** A start that is killed after its copy was named and before its record: nothing gets to clean up. */
  const killedBeforeRecord = (): CopyDisk =>
    withDisk({
      async writeAtomic() {
        throw Object.assign(new Error('killed'), { code: 'EIO' });
      },
      async removeTree(path) {
        if (/\/\d{8}T\d{6}Z-/u.test(path)) throw Object.assign(new Error('killed'), { code: 'EIO' });
        await nodeCopyDisk().removeTree(path);
      },
    });

  test('a start killed between the copy and the record copies again; the pair keeps ONE copy when the build had served', async () => {
    const h = await home();
    record(h, OLD, true);
    await run(h, NEW, killedBeforeRecord());
    expect(backupsOf(h)).toHaveLength(1);
    expect((await readLastBuild(nodeCopyDisk(), h))?.build).toEqual(OLD);
    const again = await run(h, NEW, nodeCopyDisk(), NOW + 60_000);
    expect(again.kind).toBe('copied');
    expect(backupsOf(h)).toHaveLength(1);
    expect(backupsOf(h)[0]).toContain('20261224T153100Z');
    expect((await readLastBuild(nodeCopyDisk(), h))?.build).toEqual(NEW);
  });

  test('the newest copy of a home that served is never removed by the program: A served, B died half way, A started on it and never served, B again', async () => {
    const h = await home();
    record(h, OLD, true);
    // A -> B: the one good copy, C1
    expect((await run(h, NEW)).kind).toBe('copied');
    const c1 = backupsOf(h)[0] as string;
    expect(CopyListSchema.parse(JSON.parse(readFileSync(`${h}/backups/${c1}/${COPY_LIST_NAME}`, 'utf8'))).fromServed).toBe(true);
    // B died half way (its record says it started, never served); A starts on what B touched: C2 of a damaged home
    expect((await run(h, OLD, nodeCopyDisk(), NOW + 60_000)).kind).toBe('copied');
    // B again: from = A, which never served: C3 of a damaged home. C1 is the only good one and must stay.
    expect((await run(h, NEW, nodeCopyDisk(), NOW + 120_000)).kind).toBe('copied');
    expect(backupsOf(h)).toContain(c1);
    expect(backupsOf(h)).toHaveLength(3);
    // and it survives the prune that follows a serving build: the two newest are kept AND the good one
    await markServedAndPrune(nodeCopyDisk(), h, recordFor(NEW, 5, undefined), NOW + 180_000);
    expect(backupsOf(h)).toContain(c1);
    expect(backupsOf(h)).toHaveLength(3);
    expect(readFileSync(`${h}/backups/${c1}/state/mcp/evening.json`, 'utf8')).toBe('{"a":1}');
  });

  test('a copy of a home that never served does not make the older one of its pair go', async () => {
    const h = await home();
    record(h, OLD);
    await run(h, NEW, killedBeforeRecord());
    await run(h, NEW, nodeCopyDisk(), NOW + 60_000);
    expect(backupsOf(h)).toHaveLength(2);
  });

  test('A, then B, back to A that works for a week, then B again: the copy holds what A wrote in that week', async () => {
    const h = await home();
    record(h, OLD, true);
    expect((await run(h, NEW)).kind).toBe('copied');
    // B ran and served; the owner went back to A, which recorded itself and wrote new data
    record(h, OLD, true);
    put(`${h}/state/mcp/evening.json`, '{"a":"a week of work"}');
    const week = NOW + 7 * 24 * 3_600_000;
    expect((await run(h, NEW, nodeCopyDisk(), week)).kind).toBe('copied');
    expect(backupsOf(h)).toHaveLength(1);
    expect(readFileSync(`${h}/backups/${backupsOf(h)[0]}/state/mcp/evening.json`, 'utf8')).toBe(
      '{"a":"a week of work"}',
    );
  });

  test('another pair is another copy', async () => {
    const h = await home();
    record(h, OLD);
    await run(h, NEW);
    await run(h, { ...NEW, buildTime: 300 }, nodeCopyDisk(), NOW + 60_000);
    expect(backupsOf(h)).toHaveLength(2);
  });

  test('a half copy of a dead start is removed, whole ones stay', async () => {
    const h = await home();
    record(h, OLD);
    put(`${h}/backups/.partial-20261224T100000Z/state/x`, 'half');
    await run(h, NEW);
    expect(backupsOf(h).some(name => name.startsWith('.partial-'))).toBe(false);
    expect(backupsOf(h)).toHaveLength(1);
  });
});

describe('the copy is judged whole before anything goes on', () => {
  test('a copy that lost bytes is refused with one sentence, removed, and nothing in the home changed', async () => {
    const h = await home();
    record(h, OLD);
    const disk = withDisk({
      async copyFile(from, to, mode) {
        await nodeCopyDisk().copyFile(from, to, mode);
        if (to.endsWith('evening.json')) writeFileSync(to, '');
      },
    });
    const outcome = await run(h, NEW, disk);
    expect(outcome.kind).toBe('refused');
    if (outcome.kind === 'refused') {
      expect(outcome.sentence).toContain('did not pass its checks');
      expect(outcome.sentence).toContain('Nothing was changed');
    }
    expect(backupsOf(h)).toEqual([]);
    expect(readFileSync(`${h}/state/mcp/evening.json`, 'utf8')).toBe('{"a":1}');
  });

  test('a database that does not open from the copy refuses the start', async () => {
    const h = await home();
    record(h, OLD);
    put(`${h}/state/asks/asks.sqlite`, 'this is not a database file at all, it only has the name');
    const outcome = await run(h, NEW);
    expect(outcome.kind).toBe('refused');
    if (outcome.kind === 'refused') expect(outcome.sentence).toContain('state/asks/asks.sqlite');
    expect(backupsOf(h)).toEqual([]);
  });
});

describe('room is known before the first byte', () => {
  test('not enough room and other forms: the start is refused with the number to free, and nothing was written', async () => {
    const h = await home();
    record(h, OLD);
    const outcome = await run(h, NEW, withDisk({ freeBytes: async () => 1_000_000 }));
    expect(outcome.kind).toBe('refused');
    if (outcome.kind === 'refused') {
      expect(outcome.sentence).toMatch(/Free \d+ MB or more/u);
      expect(outcome.sentence).toContain('Nothing was changed');
    }
    expect(existsSync(`${h}/backups`)).toBe(false);
  });

  test('no record at all counts as other forms', async () => {
    const h = await home();
    const outcome = await run(h, NEW, withDisk({ freeBytes: async () => 1_000_000 }));
    expect(outcome.kind).toBe('refused');
  });

  test('not enough room but the same forms: it starts without a copy, and says so', async () => {
    const h = await home();
    record(h, { ...OLD, forms: NEW.forms });
    const outcome = await run(h, NEW, withDisk({ freeBytes: async () => 1_000_000 }));
    expect(outcome.kind).toBe('without-copy');
    if (outcome.kind === 'without-copy') expect(outcome.note).toContain('without a copy');
    expect(existsSync(`${h}/backups`)).toBe(false);
  });

  test('a disk that fills during the copy ends the same way, and the half copy is removed', async () => {
    const h = await home();
    record(h, OLD);
    const full = withDisk({
      async copyFile() {
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      },
    });
    expect((await run(h, NEW, full)).kind).toBe('refused');
    expect(backupsOf(h)).toEqual([]);
    record(h, { ...OLD, forms: NEW.forms });
    expect((await run(h, NEW, full)).kind).toBe('without-copy');
    expect(backupsOf(h)).toEqual([]);
  });
});

describe('the record and the two copies kept', () => {
  test('the record is read back, the first start of a build keeps its time, and a damaged record is no record', async () => {
    const h = await home();
    expect(await readLastBuild(nodeCopyDisk(), h)).toBeUndefined();
    const made = recordFor(NEW, 5, undefined);
    put(`${h}/state/kernel/last-build.json`, serializeLastBuild(made));
    expect(await readLastBuild(nodeCopyDisk(), h)).toEqual(made);
    expect(recordFor(NEW, 99, made)).toBe(made);
    put(`${h}/state/kernel/last-build.json`, '{"format":2}');
    expect(await readLastBuild(nodeCopyDisk(), h)).toBeUndefined();
  });

  test('an old copy is given up only after the new build served, and two are kept', async () => {
    const h = await home();
    for (const [at, build] of [
      [0, OLD],
      [1, { ...OLD, buildTime: 150 }],
      [2, NEW],
    ] as const) {
      record(h, build);
      await run(h, { ...build, buildTime: build.buildTime + 1 }, nodeCopyDisk(), NOW + at * 60_000);
    }
    expect(backupsOf(h)).toHaveLength(3);
    const served = await markServedAndPrune(nodeCopyDisk(), h, recordFor(NEW, 5, undefined), NOW);
    expect(served.servedAt).toBe(NOW);
    expect(backupsOf(h)).toHaveLength(2);
    expect(backupsOf(h).every(name => name >= '20261224T153100Z')).toBe(true);
  });
});

describe('a folder nobody may read', () => {
  test('is named in the copy and left out, and the start goes on', async () => {
    if (process.getuid?.() === 0) return;
    const h = await home();
    record(h, OLD);
    mkdirSync(`${h}/state/locked`, { mode: 0o000 });
    try {
      const outcome = await run(h, NEW);
      expect(outcome.kind).toBe('copied');
      const copy = `${h}/backups/${backupsOf(h)[0]}`;
      const list = CopyListSchema.parse(JSON.parse(readFileSync(`${copy}/${COPY_LIST_NAME}`, 'utf8')));
      expect(list.skipped).toContainEqual({ path: 'state/locked', why: 'unreadable' });
    } finally {
      chmodSync(`${h}/state/locked`, 0o700);
    }
  });
});

describe('a database another program holds is waited for, then named', () => {
  test('a program that lets go within the wait does not stop the start', async () => {
    const h = await home();
    record(h, OLD);
    let asked = 0;
    const slept: number[] = [];
    const disk = withDisk({
      async heldOpen(paths) {
        asked += 1;
        return asked < 4 ? [{ path: paths[0] as string, pid: 4242, program: 'worker' }] : [];
      },
    });
    const outcome = await copyBeforeStart({
      home: h,
      build: NEW,
      skips: SKIPS,
      nowMs: NOW,
      disk,
      sleep: async ms => void slept.push(ms),
    });
    expect(outcome.kind).toBe('copied');
    expect(asked).toBe(4);
    expect(slept).toHaveLength(3);
  });

  test('one that never does is named with its process id after about ten seconds, and nothing is changed', async () => {
    const h = await home();
    record(h, OLD);
    const slept: number[] = [];
    const disk = withDisk({
      heldOpen: async paths => [
        { path: paths.find(path => path.endsWith('board.sqlite')) as string, pid: 4242, program: 'worker' },
      ],
    });
    const outcome = await copyBeforeStart({
      home: h,
      build: NEW,
      skips: SKIPS,
      nowMs: NOW,
      disk,
      sleep: async ms => void slept.push(ms),
    });
    expect(outcome.kind).toBe('refused');
    if (outcome.kind === 'refused') {
      expect(outcome.sentence).toContain('worker (process 4242) has state/board/board.sqlite open');
      expect(outcome.sentence).toContain('Nothing was changed');
    }
    expect(slept.reduce((sum, ms) => sum + ms, 0)).toBe(10_000);
    expect(backupsOf(h)).toEqual([]);
    expect((await readLastBuild(nodeCopyDisk(), h))?.build).toEqual(OLD);
  });
});

describe.skipIf(process.platform !== 'linux')('a REAL second program that closes its database during the wait', () => {
  test('its -wal is written into the file and removed: the home is listed again, the start serves, the copy holds its rows', async () => {
    const root = await mkdtemp(`${tmpdir()}/fy-copy-held-`);
    roots.push(root);
    const h = `${root}/home`;
    put(`${h}/home.json`, '{"format":1}');
    put(`${h}/config/host.yaml`, 'name: box\n');
    put(`${h}/state/mcp/evening.json`, '{"a":1}');
    record(h, OLD, true);
    // The worker: a WAL database whose newest rows lie only in the -wal, held open 1.5 s and then closed properly.
    const script = `
      const { Database } = require('bun:sqlite');
      const db = new Database(process.argv[1]);
      db.run('PRAGMA journal_mode = WAL');
      db.run('PRAGMA wal_autocheckpoint = 0');
      db.run('CREATE TABLE t (n INTEGER)');
      for (let n = 0; n < 40; n += 1) db.run('INSERT INTO t VALUES (?)', [n]);
      console.log('ready');
      setTimeout(() => { db.close(); process.exit(0); }, 1500);
    `;
    mkdirSync(`${h}/state/board`, { recursive: true });
    const child = Bun.spawn([process.execPath, '-e', script, `${h}/state/board/board.sqlite`], {
      stdout: 'pipe',
      stderr: 'inherit',
    });
    try {
      const reader = child.stdout.getReader();
      await reader.read(); // "ready": the database is open and its -wal holds the rows
      expect(existsSync(`${h}/state/board/board.sqlite-wal`)).toBe(true);
      const outcome = await run(h, NEW);
      expect(outcome.kind).toBe('copied');
      const copy = `${h}/backups/${backupsOf(h)[0]}`;
      expect(countRows(`${copy}/state/board/board.sqlite`)).toBe(40);
    } finally {
      child.kill();
      await child.exited;
    }
  });
});
