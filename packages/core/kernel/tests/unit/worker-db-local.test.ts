import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLocalWorkerDb } from '../../worker-db/local.ts';

const clock = { nowMs: () => 1_000 };
const folder = (): string => mkdtempSync(join(tmpdir(), 'local-db-'));
const stamp = (id: string) => ({ caller: 'tails', requestId: id, digest: id, result: '{}' });

describe('the worker database of a process with no kernel around it', () => {
  test('builds the standard tables and the caller schema, then answers writes and reads through the worker code', async () => {
    const opened = openLocalWorkerDb({
      file: join(folder(), 'tails.sqlite'),
      schema: ['CREATE TABLE t (a INTEGER)'],
      clock,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const db = opened.value;
    const written = await db.mutate({
      request: stamp('r1'),
      statements: [{ sql: 'INSERT INTO t (a) VALUES (?)', params: [7] }],
    });
    expect(written.ok && written.value.replayed).toBe(false);
    const again = await db.mutate({
      request: stamp('r1'),
      statements: [{ sql: 'INSERT INTO t (a) VALUES (?)', params: [7] }],
    });
    expect(again.ok && again.value.replayed).toBe(true);
    expect(await db.read('SELECT a FROM t')).toEqual({ ok: true, value: [{ a: 7 }] });
    expect(await db.page('SELECT a FROM t LIMIT 5')).toEqual({ ok: true, value: [{ a: 7 }] });
    const unbounded = await db.page('SELECT a FROM t');
    expect(unbounded.ok).toBe(false);
    db.close();
  });

  test('keeps the file private and reopens what it built', async () => {
    const file = join(folder(), 'tails.sqlite');
    const first = openLocalWorkerDb({ file, schema: ['CREATE TABLE t (a INTEGER)'], clock });
    if (!first.ok) throw new Error('did not open');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await first.value.mutate({ request: stamp('r1'), statements: [{ sql: 'INSERT INTO t (a) VALUES (1)' }] });
    first.value.close();
    const second = openLocalWorkerDb({ file, schema: ['CREATE TABLE t (a INTEGER)'], clock });
    if (!second.ok) throw new Error('did not reopen');
    expect(await second.value.read('SELECT count(*) AS n FROM t')).toEqual({ ok: true, value: [{ n: 1 }] });
    second.value.close();
  });

  test('a file an older build made gets the appended columns and indexes and keeps its rows; an unsafe ALTER is refused and nothing runs', async () => {
    const file = join(folder(), 'tails.sqlite');
    const base = ['CREATE TABLE t (a INTEGER)'];
    const first = openLocalWorkerDb({ file, schema: base, clock });
    if (!first.ok) throw new Error('did not open');
    await first.value.mutate({ request: stamp('r1'), statements: [{ sql: 'INSERT INTO t (a) VALUES (7)' }] });
    first.value.close();
    for (const unsafe of [
      'ALTER TABLE t ADD COLUMN b INTEGER NOT NULL',
      'ALTER TABLE t ADD COLUMN b INTEGER CHECK (b > 0)',
      'ALTER TABLE t DROP COLUMN a',
      'DELETE FROM t',
    ]) {
      const opened = openLocalWorkerDb({ file, schema: [...base, unsafe], clock });
      expect(opened.ok ? 'opened' : opened.error.kind === 'failed' ? opened.error.message : '').toContain(
        'refused, nothing was run',
      );
    }
    const grown = [...base, 'ALTER TABLE t ADD COLUMN b INTEGER NOT NULL DEFAULT 1', 'CREATE INDEX t_b ON t (b)'];
    for (let time = 0; time < 2; time += 1) {
      const opened = openLocalWorkerDb({ file, schema: grown, clock });
      if (!opened.ok) throw new Error(JSON.stringify(opened.error));
      expect(await opened.value.read('SELECT a, b FROM t')).toEqual({ ok: true, value: [{ a: 7, b: 1 }] });
      opened.value.close();
    }
  });

  test('says why a file it cannot open is not opened, as a value', () => {
    const opened = openLocalWorkerDb({ file: join(folder(), 'no', 'such', 'folder', 'x.sqlite'), schema: [], clock });
    expect(opened.ok).toBe(false);
  });

  test('a call with a deadline already past is answered timeout, not run', async () => {
    const opened = openLocalWorkerDb({ file: join(folder(), 'x.sqlite'), schema: [], clock });
    if (!opened.ok) throw new Error('did not open');
    const late = await opened.value.read('SELECT 1 AS n', [], { deadlineMs: -1 });
    expect(late).toEqual({ ok: false, error: { kind: 'timeout' } });
    opened.value.close();
  });
});

const refusal = (opened: ReturnType<typeof openLocalWorkerDb>): string =>
  opened.ok ? 'opened' : opened.error.kind === 'failed' ? opened.error.message : opened.error.kind;
const SCHEMA = ['CREATE TABLE t (a INTEGER)'];

describe('where the file may live and who may have it (review round 1)', () => {
  test('a file that says it was written by a newer format is refused and left exactly as it was', () => {
    const file = join(folder(), 'tails.sqlite');
    const first = openLocalWorkerDb({ file, schema: SCHEMA, clock });
    if (!first.ok) throw new Error('did not open');
    first.value.close();
    const raw = new Database(file);
    raw.run('PRAGMA user_version = 999');
    raw.close();
    const before = readFileSync(file);
    const second = openLocalWorkerDb({ file, schema: SCHEMA, clock });
    expect(refusal(second)).toContain('newer Ferretry');
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  test('a file with tables and no format number is refused, not adopted', () => {
    const file = join(folder(), 'foreign.sqlite');
    const raw = new Database(file);
    raw.run('CREATE TABLE t (a INTEGER)');
    raw.close();
    expect(refusal(openLocalWorkerDb({ file, schema: SCHEMA, clock }))).toContain('no "format" number');
  });

  test('a link at the file path is refused and what it points at is never opened or changed', () => {
    const dir = folder();
    const target = join(dir, 'elsewhere.sqlite');
    writeFileSync(target, 'not a database');
    chmodSync(target, 0o644);
    symlinkSync(target, join(dir, 'tails.sqlite'));
    expect(openLocalWorkerDb({ file: join(dir, 'tails.sqlite'), schema: SCHEMA, clock }).ok).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('not a database');
    expect(statSync(target).mode & 0o777).toBe(0o644);
  });

  test('a file with a second name is refused', () => {
    const dir = folder();
    const first = openLocalWorkerDb({ file: join(dir, 'a.sqlite'), schema: SCHEMA, clock });
    if (!first.ok) throw new Error('did not open');
    first.value.close();
    linkSync(join(dir, 'a.sqlite'), join(dir, 'b.sqlite'));
    expect(refusal(openLocalWorkerDb({ file: join(dir, 'a.sqlite'), schema: SCHEMA, clock }))).toContain(
      'more than one name',
    );
  });

  test('a folder that is not private, or is a link, is refused before anything is made in it', () => {
    const open = folder();
    chmodSync(open, 0o755);
    expect(refusal(openLocalWorkerDb({ file: join(open, 'x.sqlite'), schema: SCHEMA, clock }))).toContain('private');
    expect(() => statSync(join(open, 'x.sqlite'))).toThrow();
    const real = folder();
    const via = join(folder(), 'via');
    symlinkSync(real, via);
    expect(openLocalWorkerDb({ file: join(via, 'x.sqlite'), schema: SCHEMA, clock }).ok).toBe(false);
    expect(() => statSync(join(real, 'x.sqlite'))).toThrow();
  });

  test('a file made loose beforehand is narrowed to private before SQLite writes into it', () => {
    const dir = folder();
    const file = join(dir, 'x.sqlite');
    writeFileSync(file, '');
    chmodSync(file, 0o666);
    const opened = openLocalWorkerDb({ file, schema: SCHEMA, clock });
    expect(opened.ok).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    if (opened.ok) opened.value.close();
  });

  test('a second owner is refused with a sentence and never opens the store; once the first lets go it may', () => {
    const file = join(folder(), 'tails.sqlite');
    const first = openLocalWorkerDb({ file, schema: SCHEMA, clock });
    if (!first.ok) throw new Error('did not open');
    const second = openLocalWorkerDb({ file, schema: ['CREATE TABLE u (b INTEGER)'], clock });
    expect(refusal(second)).toContain('already in use by another process');
    first.value.close();
    const third = openLocalWorkerDb({ file, schema: SCHEMA, clock });
    expect(third.ok).toBe(true);
    if (third.ok) third.value.close();
  });

  test('a setup that fails lets go of the lease and the handle, so the next try is not locked out', () => {
    const file = join(folder(), 'tails.sqlite');
    expect(openLocalWorkerDb({ file, schema: ['NOT SQL'], clock }).ok).toBe(false);
    const again = openLocalWorkerDb({ file, schema: SCHEMA, clock });
    expect(again.ok).toBe(true);
    if (again.ok) again.value.close();
  });

  test('a folder made by the caller is checked, not assumed: one made with the wrong owner bits is not used', () => {
    const dir = join(folder(), 'sub');
    mkdirSync(dir, { mode: 0o777 });
    chmodSync(dir, 0o770);
    expect(refusal(openLocalWorkerDb({ file: join(dir, 'x.sqlite'), schema: SCHEMA, clock }))).toContain('private');
  });

  test('a name swapped between the claim and the open is refused, for the store and for its lease', () => {
    const swap = (which: string) => (file: string) => {
      if (!file.endsWith(which)) return;
      // The new file is made while the old one still exists, so it cannot be given the old inode number.
      writeFileSync(`${file}.new`, '');
      chmodSync(`${file}.new`, 0o600);
      renameSync(`${file}.new`, file);
    };
    const dir = folder();
    expect(
      refusal(
        openLocalWorkerDb({
          file: join(dir, 'a.sqlite'),
          schema: SCHEMA,
          clock,
          betweenClaimAndOpen: swap('a.sqlite'),
        }),
      ),
    ).toContain('changed while');
    const other = folder();
    expect(
      refusal(
        openLocalWorkerDb({ file: join(other, 'b.sqlite'), schema: SCHEMA, clock, betweenClaimAndOpen: swap('.lock') }),
      ),
    ).toContain('changed while');
  });

  test('something that is not a plain file at the path is refused', () => {
    const dir = folder();
    const made = Bun.spawnSync(['mkfifo', join(dir, 'pipe.sqlite')]);
    expect(made.exitCode).toBe(0);
    expect(refusal(openLocalWorkerDb({ file: join(dir, 'pipe.sqlite'), schema: SCHEMA, clock }))).toContain(
      'not a plain file',
    );
  });
});
