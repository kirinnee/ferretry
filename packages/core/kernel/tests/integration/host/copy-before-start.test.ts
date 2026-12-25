import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { bootHost, type HostOptions, type RunningHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';

const roots: string[] = [];
const running: RunningHost[] = [];
afterEach(async () => {
  for (const host of running.splice(0)) await host.stop();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(): Promise<{ home: string; options: (buildTime: number) => HostOptions }> {
  const root = await mkdtemp(`${tmpdir()}/fy-copy-boot-`);
  roots.push(root);
  const home = `${root}/home`;
  return {
    home,
    options: buildTime => ({
      home,
      version: '5.0.0',
      buildTime,
      implementations: [],
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    }),
  };
}

/** The copies (and unfinished ones) in backups/: not the notes beside them (the last start's sentence). */
const copies = (home: string): string[] =>
  existsSync(`${home}/backups`) ? readdirSync(`${home}/backups`).filter(name => name !== 'last-start.json') : [];

async function start(options: HostOptions): Promise<RunningHost> {
  const boot = await bootHost(options);
  if (boot.kind !== 'running') throw new Error(boot.sentence);
  running.push(boot.host);
  return boot.host;
}

test('a daemon of another build copies the home first; the same build does not; it records itself once it serves', async () => {
  const { home, options } = await fixture();
  // first start on a new home: nothing to copy, and the build is recorded
  const first = await start(options(100));
  await first.stop();
  running.pop();
  expect(copies(home)).toEqual([]);
  const record = JSON.parse(readFileSync(`${home}/state/kernel/last-build.json`, 'utf8'));
  expect(record.build).toMatchObject({ version: '5.0.0', buildTime: 100 });
  expect(typeof record.servedAt).toBe('number');

  // something the owner has, written while no daemon ran
  await mkdir(`${home}/state/notes`, { recursive: true });
  writeFileSync(`${home}/state/notes/mine.json`, '{"keep":"me"}', { mode: 0o600 });

  // the same build again: no copy
  const again = await start(options(100));
  await again.stop();
  running.pop();
  expect(copies(home)).toEqual([]);

  // another build: one copy, made BEFORE the new record, of the home as the old build left it
  const next = await start(options(200));
  const [name] = copies(home);
  expect(copies(home)).toHaveLength(1);
  const copied = `${home}/backups/${name}`;
  expect(readFileSync(`${copied}/state/notes/mine.json`, 'utf8')).toBe('{"keep":"me"}');
  expect(JSON.parse(readFileSync(`${copied}/state/kernel/last-build.json`, 'utf8')).build.buildTime).toBe(100);
  expect(JSON.parse(readFileSync(`${home}/state/kernel/last-build.json`, 'utf8')).build.buildTime).toBe(200);
  // the signing key never goes into a copy
  expect(existsSync(`${copied}/state/kernel/identity.json`)).toBe(false);
  expect(existsSync(`${home}/state/kernel/identity.json`)).toBe(true);
  await next.stop();
  running.pop();
});

test('another program that has a database of the home open stops the start with one sentence and changes nothing', async () => {
  if (process.platform !== 'linux') return;
  const { home, options } = await fixture();
  const first = await start(options(100));
  await first.stop();
  running.pop();
  await mkdir(`${home}/state/notes`, { recursive: true });
  const database = `${home}/state/notes/held.sqlite`;
  const made = new Database(database);
  made.run('CREATE TABLE t (n INTEGER)');
  made.close();
  const holder = Bun.spawn(['tail', '-f', database], { stdout: 'ignore', stderr: 'ignore' });
  try {
    await Bun.sleep(300);
    const second = await bootHost(options(200));
    expect(second.kind).toBe('refused');
    if (second.kind === 'refused') {
      expect(second.cause).toBe('copy');
      expect(second.sentence).toContain('state/notes/held.sqlite');
      expect(second.sentence).toContain(`tail (process ${holder.pid})`);
      expect(second.sentence).toContain('Nothing was changed');
    }
    expect(copies(home)).toEqual([]);
    // the refusal is also left where `fy daemon status` reads it when no daemon answers
    expect(existsSync(`${home}/backups/last-start.json`)).toBe(true);
    expect(JSON.parse(readFileSync(`${home}/state/kernel/last-build.json`, 'utf8')).build.buildTime).toBe(100);
  } finally {
    holder.kill();
    await holder.exited;
  }
});

test('a program that lets go of the database within the wait does not stop the start', async () => {
  if (process.platform !== 'linux') return;
  const { home, options } = await fixture();
  const first = await start(options(100));
  await first.stop();
  running.pop();
  await mkdir(`${home}/state/notes`, { recursive: true });
  const database = `${home}/state/notes/held.sqlite`;
  const made = new Database(database);
  made.run('CREATE TABLE t (n INTEGER)');
  made.close();
  const holder = Bun.spawn(['tail', '-f', database], { stdout: 'ignore', stderr: 'ignore' });
  await Bun.sleep(300);
  setTimeout(() => holder.kill(), 1500);
  const second = await bootHost(options(200));
  expect(second.kind).toBe('running');
  if (second.kind === 'running') running.push(second.host);
  await holder.exited;
  expect(copies(home)).toHaveLength(1);
});

test('a REAL program that closes its WAL database during the wait: the home is listed again, the start serves, the copy holds the rows that lay only in the -wal', async () => {
  if (process.platform !== 'linux') return;
  const { home, options } = await fixture();
  const first = await start(options(100));
  await first.stop();
  running.pop();
  await mkdir(`${home}/state/notes`, { recursive: true });
  const database = `${home}/state/notes/busy.sqlite`;
  // A worker: a WAL database whose newest rows lie only in the -wal, held open about 1.5 s, then closed properly (the
  // -wal is written into the file and removed, the -shm is removed).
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
  const worker = Bun.spawn([process.execPath, '-e', script, database], { stdout: 'pipe', stderr: 'inherit' });
  try {
    await worker.stdout.getReader().read();
    expect(existsSync(`${database}-wal`)).toBe(true);
    const second = await bootHost(options(200));
    expect(second.kind).toBe('running');
    if (second.kind === 'running') running.push(second.host);
    const [name] = copies(home);
    expect(copies(home)).toHaveLength(1);
    const copied = new Database(`${home}/backups/${name}/state/notes/busy.sqlite`, { readonly: true });
    try {
      expect(copied.query<{ c: number }, []>('SELECT count(*) AS c FROM t').get()?.c).toBe(40);
    } finally {
      copied.close();
    }
  } finally {
    worker.kill();
    await worker.exited;
  }
});
