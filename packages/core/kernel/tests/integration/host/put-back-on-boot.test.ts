/**
 * The way back for data, through the real host: build 100 serves and writes; build 200 copies the home, opens it and changes
 * it (a new table, a rewritten document, a file of its own); the update judges it unhealthy and leaves one request; build 100
 * starts on the same folder and puts its own data back before anything opens it.
 */
import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PUT_BACK_REQUEST_PATH, PUT_BACK_JOURNAL_PATH, LAST_PUT_BACK_PATH } from '../../../contract/copies.ts';
import { bootHost, type HostOptions, type RunningHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';

const roots: string[] = [];
const running: RunningHost[] = [];
afterEach(async () => {
  for (const host of running.splice(0)) await host.stop();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(): Promise<{ home: string; options: (buildTime: number) => HostOptions }> {
  const root = await mkdtemp(`${tmpdir()}/fy-putback-boot-`);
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

async function start(options: HostOptions): Promise<RunningHost> {
  const boot = await bootHost(options);
  if (boot.kind !== 'running') throw new Error(boot.sentence);
  running.push(boot.host);
  return boot.host;
}

const stop = async (host: RunningHost): Promise<void> => {
  await host.stop();
  running.splice(running.indexOf(host), 1);
};

const tables = (path: string): string[] => {
  const db = new Database(path, { readonly: true });
  try {
    return db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map(row => row.name);
  } finally {
    db.close();
  }
};

test('build 100 puts its own data back before it opens the home the failed build 200 changed, and serves', async () => {
  const { home, options } = await fixture();
  await stop(await start(options(100)));
  // what the owner has at build 100: a document, and a database whose rows lie in its main file
  await mkdir(`${home}/state/notes`, { recursive: true });
  writeFileSync(`${home}/state/notes/mine.json`, '{"keep":"me"}', { mode: 0o600 });
  const made = new Database(`${home}/state/notes/busy.sqlite`);
  made.run('CREATE TABLE t (n INTEGER)');
  for (let n = 0; n < 30; n += 1) made.run('INSERT INTO t VALUES (?)', [n]);
  made.close();
  const oldBuild = JSON.parse(readFileSync(`${home}/state/kernel/last-build.json`, 'utf8')).build;

  // build 200 starts: it copies first, then changes the home as a newer build does
  const second = await start(options(200));
  const [copy] = readdirSync(`${home}/backups`).filter(name => /^\d{8}T\d{6}Z-/u.test(name));
  expect(copy).toBeDefined();
  await stop(second);
  writeFileSync(`${home}/state/notes/mine.json`, '{"keep":"me","and":"what the new build wrote"}');
  writeFileSync(`${home}/state/notes/new-store.json`, '{"added":"by 200"}');
  const changed = new Database(`${home}/state/notes/busy.sqlite`);
  changed.run('CREATE TABLE added_by_200 (x TEXT)');
  changed.run('INSERT INTO t VALUES (1000)');
  changed.close();

  // the update judged 200 unhealthy: one request, naming the copy 200 made from this very build
  writeFileSync(
    `${home}/${PUT_BACK_REQUEST_PATH}`,
    JSON.stringify({ format: 1, copy, for: oldBuild, at: Date.now() }),
    { mode: 0o600 },
  );

  // build 100 starts on the same folder
  const third = await start(options(100));
  // what the start said about the request (a declined one says why in this file)
  const said = existsSync(`${home}/${LAST_PUT_BACK_PATH}`)
    ? readFileSync(`${home}/${LAST_PUT_BACK_PATH}`, 'utf8')
    : 'no result';
  expect(said).toContain('"outcome": "done"');
  expect(readFileSync(`${home}/state/notes/mine.json`, 'utf8')).toBe('{"keep":"me"}');
  expect(existsSync(`${home}/state/notes/new-store.json`)).toBe(false);
  expect(tables(`${home}/state/notes/busy.sqlite`)).toEqual(['t']);
  const db = new Database(`${home}/state/notes/busy.sqlite`, { readonly: true });
  expect(db.query<{ c: number }, []>('SELECT count(*) AS c FROM t').get()?.c).toBe(30);
  db.close();
  // nothing was deleted: what 200 wrote is set aside
  const [aside] = readdirSync(`${home}/backups`).filter(name => name.startsWith('undone-'));
  expect(aside).toBeDefined();
  expect(readFileSync(`${home}/backups/${aside}/state/notes/new-store.json`, 'utf8')).toBe('{"added":"by 200"}');
  expect(tables(`${home}/backups/${aside}/state/notes/busy.sqlite`)).toEqual(['added_by_200', 't']);
  // the request and the journal are gone; the result says what was done
  expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(false);
  expect(existsSync(`${home}/${PUT_BACK_JOURNAL_PATH}`)).toBe(false);
  expect(JSON.parse(readFileSync(`${home}/${LAST_PUT_BACK_PATH}`, 'utf8'))).toMatchObject({ outcome: 'done' });
  await stop(third);
});

test('a request meant for another build is declined, removed, and the start goes on with the data as it is', async () => {
  const { home, options } = await fixture();
  await stop(await start(options(100)));
  await stop(await start(options(200)));
  const [copy] = readdirSync(`${home}/backups`).filter(name => /^\d{8}T\d{6}Z-/u.test(name));
  writeFileSync(`${home}/state/notes.json`, '{"written":"by 200"}');
  writeFileSync(
    `${home}/${PUT_BACK_REQUEST_PATH}`,
    JSON.stringify({ format: 1, copy, for: { version: '5.0.0', buildTime: 999, forms: 'x' }, at: Date.now() }),
  );
  const again = await start(options(200));
  expect(readFileSync(`${home}/state/notes.json`, 'utf8')).toBe('{"written":"by 200"}');
  expect(existsSync(`${home}/${PUT_BACK_REQUEST_PATH}`)).toBe(false);
  await stop(again);
});
