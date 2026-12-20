import { describe, expect, test } from 'bun:test';
import { mkdtempSync, statSync } from 'node:fs';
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
