import { describe, expect, test } from 'bun:test';
import { readRows } from '../../../../../kernel/worker-db/ops.ts';
import { createTailLogReader } from '../../../../daemon/lib/tail-log/reader.ts';
import { PAGE_RECORDS } from '../../../../daemon/lib/tail-log/schema.ts';
import { createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, entry, ferret, sqliteDouble } from './support.ts';

const seq = (rows: readonly { readonly version: { readonly seq: number } }[]): number[] =>
  rows.map(row => row.version.seq);

async function seeded(count: number, over: Parameters<typeof entry>[0] = {}) {
  const db = sqliteDouble();
  const writer = createTailLogWriter({ db, clock: clock(), limits: { events: 100, bytes: 1 << 30, delayMs: 100 } });
  const writes = Array.from({ length: count }, (_, i) => writer.append(entry({ n: i + 1, ...over })));
  await writer.flush();
  await Promise.all(writes);
  return { db, writer, reader: createTailLogReader(db) };
}

/** The store's own caps (a page 256 KiB, a point read 1 MiB), over the real sqlite of the double. */
const capped = (db: ReturnType<typeof sqliteDouble>): void => {
  const handle = {
    query: <R>(sql: string, params: readonly unknown[] = []) => db.raw.query(sql).all(...(params as never[])) as R[],
  } as never;
  for (const shape of ['page', 'read'] as const)
    db[shape] = (async (sql: string, params: readonly unknown[] = []) => {
      try {
        return { ok: true, value: readRows(handle, sql, params, shape === 'page' ? 'page' : 'point') };
      } catch (error) {
        return { ok: false, error: (error as { failure: never }).failure };
      }
    }) as never;
};

describe('the tail log reader: the rows BEFORE a version', () => {
  test('the query walks the unique (ferret, epoch, v) index backwards: no scan, no sort', async () => {
    const { db, reader } = await seeded(3);
    await reader.before(ferret('oak'), { epoch: 1, seq: 3 }, 50);
    const sql = db.asked.find(asked => asked.includes('<')) ?? '';
    const plan = db.raw.query(`EXPLAIN QUERY PLAN ${sql}`).all('oak', 1, 3, 50) as { detail: string }[];
    expect(plan.map(step => step.detail)).toContainEqual(
      expect.stringMatching(
        /^SEARCH tail_log USING INDEX sqlite_autoindex_tail_log_1 \(ferret=\? AND \(epoch,v\)<\(\?,\?\)\)$/u,
      ),
    );
    expect(plan.some(step => /SCAN|TEMP B-TREE/.test(step.detail) && !step.detail.includes('tail_view'))).toBe(false);
  });

  test('the newest rows below a version, oldest first, at most 50; the next page starts at the oldest one', async () => {
    const { reader } = await seeded(120);
    const first = await reader.before(ferret('oak'), { epoch: 1, seq: 121 }, 50);
    expect(first.ok && seq(first.value.rows)).toEqual(Array.from({ length: 50 }, (_, i) => 71 + i));
    expect(first.ok && first.value.below).toBe('more');
    const second = await reader.before(ferret('oak'), { epoch: 1, seq: 71 }, 50);
    expect(second.ok && seq(second.value.rows)).toEqual(Array.from({ length: 50 }, (_, i) => 21 + i));
    const last = await reader.before(ferret('oak'), { epoch: 1, seq: 21 }, 50);
    expect(last.ok && seq(last.value.rows)).toEqual(Array.from({ length: 20 }, (_, i) => 1 + i));
    expect(last.ok && last.value.below).toBe('start');
    expect(PAGE_RECORDS).toBe(50);
  });

  test('no version asks for the newest rows; a cursor above the head is the head; more than 50 is 50', async () => {
    const { reader } = await seeded(60);
    const newest = await reader.before(ferret('oak'), undefined, 500);
    expect(newest.ok && seq(newest.value.rows)).toEqual(Array.from({ length: 50 }, (_, i) => 11 + i));
    const above = await reader.before(ferret('oak'), { epoch: 9, seq: 9_999 }, 3);
    expect(above.ok && seq(above.value.rows)).toEqual([58, 59, 60]);
  });

  test('a page crosses an epoch: the old epoch is below the new one, in order, each row once', async () => {
    const { db, reader, writer } = await seeded(3);
    const more = [writer.append(entry({ n: 4, newEpoch: true })), writer.append(entry({ n: 5 }))];
    await writer.flush();
    await Promise.all(more);
    const page = await reader.before(ferret('oak'), { epoch: 2, seq: 2 }, 50);
    expect(page.ok && page.value.rows.map(row => `${row.version.epoch}.${row.version.seq}`)).toEqual([
      '1.1',
      '1.2',
      '1.3',
      '2.1',
    ]);
    expect(page.ok && page.value.below).toBe('start');
    expect(db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 5 });
  });

  test('where the log does not begin at its first record it says "gone", never "start": swept rows and a format rebuild', async () => {
    const { db, reader } = await seeded(6);
    db.raw.run('DELETE FROM tail_log WHERE v <= 3');
    const swept = await reader.before(ferret('oak'), { epoch: 1, seq: 7 }, 50);
    expect(swept.ok && seq(swept.value.rows)).toEqual([4, 5, 6]);
    expect(swept.ok && swept.value.below).toBe('gone');
    // A cursor at the oldest row: nothing below it, and the log is not whole.
    const empty = await reader.before(ferret('oak'), { epoch: 1, seq: 4 }, 50);
    expect(empty.ok && empty.value).toEqual({ rows: [], below: 'gone' });
    // A format rebuild: every row deleted and the epoch bumped, so the first row left is (2, 1).
    db.raw.run('DELETE FROM tail_log');
    db.raw.run('UPDATE tail_view SET epoch = 2, v = 0');
    await createTailLogWriter({ db, clock: clock(), limits: { events: 1, bytes: 1 << 30, delayMs: 100 } }).append(
      entry({ n: 1 }),
    );
    const rebuilt = await reader.before(ferret('oak'), { epoch: 2, seq: 2 }, 50);
    expect(rebuilt.ok && seq(rebuilt.value.rows)).toEqual([1]);
    expect(rebuilt.ok && rebuilt.value.below).toBe('gone');
  });

  test('a ferret with no log, and another ferret, read as empty and whole, never as a neighbour', async () => {
    const { reader } = await seeded(2);
    expect(await reader.before(ferret('elm'), undefined, 50)).toEqual({
      ok: true,
      value: { rows: [], below: 'start' },
    });
  });

  test('a page the worker will not carry is asked again with fewer rows; one row that cannot be carried is named, not dropped', async () => {
    const { db, reader } = await seeded(3, { body: JSON.stringify({ text: 'x'.repeat(100_000) }) });
    capped(db);
    const page = await reader.before(ferret('oak'), undefined, 50);
    expect(page.ok && seq(page.value.rows)).toEqual([3]);
    expect(page.ok && page.value.below).toBe('more');
    const huge = await seeded(2, { body: JSON.stringify({ text: '"'.repeat(65_520) }) });
    capped(huge.db);
    // The worst a row can be: the biggest body the writer takes, all quotes, so the store's answer doubles it again.
    expect(huge.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 2 });
    const stood = await huge.reader.before(ferret('oak'), undefined, 50);
    expect(
      stood.ok &&
        stood.value.rows.map(row => ({
          seq: row.version.seq,
          id: row.recordId,
          oversize: row.oversize,
          body: row.body,
        })),
    ).toEqual([{ seq: 2, id: 'r2', oversize: true, body: '' }]);
    // The next page continues past it.
    const next = await huge.reader.before(ferret('oak'), { epoch: 1, seq: 2 }, 50);
    expect(next.ok && next.value.rows.map(row => row.recordId)).toEqual(['r1']);
  });

  test('a failure of the store, or a row that is not what the writer wrote, is a typed failure, never an empty page', async () => {
    const { db, reader } = await seeded(2);
    const page = db.page;
    db.page = async () => ({ ok: false, error: { kind: 'upgrading' } });
    expect(await reader.before(ferret('oak'), undefined, 50)).toEqual({ ok: false, error: { kind: 'upgrading' } });
    db.page = async () => ({ ok: true, value: [{ epoch: 1, v: 'x' }] }) as never;
    expect(await reader.before(ferret('oak'), undefined, 50)).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable record' },
    });
    db.page = page;
    // Rows that are not the log's first: whether older ones exist is one more read, and it may fail too.
    db.raw.run('DELETE FROM tail_log WHERE v = 1');
    db.read = async () => ({ ok: false, error: { kind: 'timeout' } });
    expect(await reader.before(ferret('oak'), { epoch: 1, seq: 3 }, 50)).toEqual({
      ok: false,
      error: { kind: 'timeout' },
    });
    // An empty page: where the log begins is one more read, and what it answers is checked.
    expect(await reader.before(ferret('oak'), { epoch: 1, seq: 2 }, 50)).toEqual({
      ok: false,
      error: { kind: 'timeout' },
    });
    db.read = async () => ({ ok: true, value: [{ nope: 1 }] }) as never;
    expect(await reader.before(ferret('oak'), { epoch: 1, seq: 2 }, 50)).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable row' },
    });
  });
});

describe('the tail log reader: where a record sits', () => {
  test('the version of an id, without its body, by the unique (ferret, record_id) index; none for an id never stored', async () => {
    const { db, reader } = await seeded(3, { body: JSON.stringify({ text: 'x'.repeat(5_000) }) });
    expect(await reader.placeOf(ferret('oak'), 'r2')).toEqual({ ok: true, value: { epoch: 1, seq: 2 } });
    expect(await reader.placeOf(ferret('oak'), 'nope')).toEqual({ ok: true, value: undefined });
    expect(await reader.placeOf(ferret('elm'), 'r2')).toEqual({ ok: true, value: undefined });
    expect(db.asked.at(-1)).not.toContain('CAST(body');
    const read = db.read;
    db.read = async () => ({ ok: false, error: { kind: 'upgrading' } });
    expect(await reader.placeOf(ferret('oak'), 'r2')).toEqual({ ok: false, error: { kind: 'upgrading' } });
    db.read = async () => ({ ok: true, value: [{ nope: 1 }] }) as never;
    expect(await reader.placeOf(ferret('oak'), 'r2')).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable row' },
    });
    db.read = read;
  });
});

describe('the tail log reader: one record by id', () => {
  test('the stored row of an id, whole; none for an id never stored or of another ferret', async () => {
    const { reader } = await seeded(3);
    const found = await reader.byId(ferret('oak'), 'r2');
    expect(found.ok && found.value).toMatchObject({ recordId: 'r2', version: { epoch: 1, seq: 2 }, body: '{"n":2}' });
    expect(await reader.byId(ferret('oak'), 'nope')).toEqual({ ok: true, value: undefined });
    expect(await reader.byId(ferret('elm'), 'r2')).toEqual({ ok: true, value: undefined });
  });

  test('the query uses the unique (ferret, record_id) index', async () => {
    const { db, reader } = await seeded(1);
    await reader.byId(ferret('oak'), 'r1');
    const sql = db.asked.at(-1) ?? '';
    const plan = db.raw.query(`EXPLAIN QUERY PLAN ${sql}`).all('oak', 'r1') as { detail: string }[];
    expect(plan.map(step => step.detail)).toContainEqual(
      expect.stringMatching(/SEARCH tail_log USING INDEX sqlite_autoindex_tail_log_2 \(ferret=\? AND record_id=\?\)/u),
    );
  });

  test('the biggest body the writer takes (128 KiB of quotes) is carried by a point read; failures are typed', async () => {
    const { db, reader } = await seeded(1, { body: JSON.stringify({ text: '"'.repeat(60_000) }) });
    capped(db);
    const found = await reader.byId(ferret('oak'), 'r1');
    expect(found.ok && found.value?.body.length).toBeGreaterThan(100_000);
    const read = db.read;
    db.read = async (sql, params) =>
      sql.includes('CAST(body')
        ? { ok: false, error: { kind: 'too-large', bytes: 9, cap: 1 } }
        : await read(sql, params);
    expect(await reader.byId(ferret('oak'), 'r1')).toEqual({
      ok: true,
      value: { ...(found.ok ? found.value : undefined)!, body: '', oversize: true },
    });
    db.read = async () => ({ ok: false, error: { kind: 'upgrading' } });
    expect(await reader.byId(ferret('oak'), 'r1')).toEqual({ ok: false, error: { kind: 'upgrading' } });
    db.read = async () => ({ ok: true, value: [{ nope: 1 }] }) as never;
    expect(await reader.byId(ferret('oak'), 'r1')).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable row' },
    });
  });
});
