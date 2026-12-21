import { describe, expect, test } from 'bun:test';
import { createTailLogReader } from '../../../../daemon/lib/tail-log/reader.ts';
import { PAGE_RECORDS } from '../../../../daemon/lib/tail-log/schema.ts';
import { createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, entry, ferret, sqliteDouble } from './support.ts';

async function seeded(count: number, over: Parameters<typeof entry>[0] = {}) {
  const db = sqliteDouble();
  const writer = createTailLogWriter({ db, clock: clock(), limits: { events: 10, bytes: 1 << 30, delayMs: 100 } });
  const writes = Array.from({ length: count }, (_, i) => writer.append(entry({ n: i + 1, ...over })));
  await writer.flush();
  await Promise.all(writes);
  return { db, reader: createTailLogReader(db) };
}

describe('the tail log reader', () => {
  test('the actual page query uses the ordered record index and the format head primary key, with no sort', async () => {
    const { db, reader } = await seeded(3);
    await reader.page(ferret('oak'), 1, 0);
    const sql = db.asked[0];
    if (sql === undefined) throw new Error('the reader made no page query');
    const plan = db.raw.query(`EXPLAIN QUERY PLAN ${sql}`).all('oak', 1, 0, 50) as { detail: string }[];
    expect(plan.map(step => step.detail)).toContainEqual(
      expect.stringMatching(
        /^SEARCH tail_log USING INDEX sqlite_autoindex_tail_log_1 \(ferret=\? AND epoch=\? AND v>\?\)$/u,
      ),
    );
    expect(plan.some(step => /SEARCH tail_view(?: EXISTS)? USING PRIMARY KEY/.test(step.detail))).toBe(true);
    expect(plan.some(step => step.detail.includes('TEMP B-TREE'))).toBe(false);
  });

  test('reads at most 50 records after a version, with the body as it was written', async () => {
    const { reader } = await seeded(120);
    const page = await reader.page(ferret('oak'), 1, 0);
    expect(page.ok && page.value.rows).toHaveLength(PAGE_RECORDS);
    const second = await reader.page(ferret('oak'), 1, 50);
    expect(second.ok && second.value.rows.map(row => row.version.seq)).toEqual(
      Array.from({ length: 50 }, (_, i) => 51 + i),
    );
    expect(second.ok && second.value.rows[0]).toEqual({
      version: { epoch: 1, seq: 51 },
      recordId: 'r51',
      kind: 'assistant-text',
      body: '{"n":51}',
      atMs: 1_051,
      sourceOffset: 5_100,
    });
    expect(second.ok && second.value.gapBefore).toBe(false);
    const tail = await reader.page(ferret('oak'), 1, 120);
    expect(tail).toEqual({ ok: true, value: { rows: [], gapBefore: false } });
  });

  test('a row of the error kind is read like any other (an older reader refused it, so readers ship first)', async () => {
    const { reader } = await seeded(1, { kind: 'error', body: '{"text":"rate limit"}' });
    const page = await reader.page(ferret('oak'), 1, 0);
    expect(page.ok && page.value.rows.map(row => row.kind)).toEqual(['error']);
  });

  test('another epoch and another ferret read as empty, never as a neighbour', async () => {
    const { reader } = await seeded(3);
    expect(await reader.page(ferret('oak'), 2, 0)).toEqual({ ok: true, value: { rows: [], gapBefore: false } });
    expect(await reader.page(ferret('elm'), 1, 0)).toEqual({ ok: true, value: { rows: [], gapBefore: false } });
  });

  test('a page the worker will not carry whole is asked again with fewer rows, down to one', async () => {
    const { db, reader } = await seeded(8);
    const page = db.page;
    const limits: unknown[] = [];
    db.page = async (sql, params) => {
      limits.push(params?.at(-1));
      return Number(params?.at(-1)) > 2
        ? { ok: false, error: { kind: 'too-large', bytes: 9, cap: 1 } }
        : await page(sql, params);
    };
    const result = await reader.page(ferret('oak'), 1, 0);
    expect(limits).toEqual([50, 25, 12, 6, 3, 1]);
    expect(result.ok && result.value.rows).toHaveLength(1);
    db.page = async () => ({ ok: false, error: { kind: 'too-large', bytes: 9, cap: 1 } });
    expect(await reader.page(ferret('oak'), 1, 0)).toEqual({
      ok: false,
      error: { kind: 'too-large', bytes: 9, cap: 1 },
    });
  });

  test('the oldest rows swept: the page says so, and an empty page past a swept range says so too', async () => {
    const { db, reader } = await seeded(6);
    db.raw.run('DELETE FROM tail_log WHERE v <= 3');
    const page = await reader.page(ferret('oak'), 1, 1);
    expect(page.ok && page.value.rows.map(row => row.version.seq)).toEqual([4, 5, 6]);
    expect(page.ok && page.value.gapBefore).toBe(true);
    db.raw.run('DELETE FROM tail_log');
    const empty = await reader.page(ferret('oak'), 1, 2);
    expect(empty).toEqual({ ok: true, value: { rows: [], gapBefore: true } });
  });

  test('the head is the newest version with the registers and the cursors kept with it; none for a ferret never logged', async () => {
    const { reader } = await seeded(2, { view: { registers: '{"r":1}', cursors: '{"c":2}' } });
    expect(await reader.head(ferret('oak'))).toEqual({
      ok: true,
      value: { version: { epoch: 1, seq: 2 }, registers: '{"r":1}', cursors: '{"c":2}', bytes: 14 },
    });
    expect(await reader.head(ferret('elm'))).toEqual({ ok: true, value: undefined });
  });

  test('the resume point is the offset in the NEWEST ROW, read back from the log, across a restart of the writer', async () => {
    const { db, reader } = await seeded(3);
    expect(await reader.resume(ferret('oak'))).toEqual({
      ok: true,
      value: { sourceOffset: 300, version: { epoch: 1, seq: 3 } },
    });
    // A new writer (a host restart) knows nothing; the next record continues the versions, and the offset moves with it.
    const again = createTailLogWriter({ db, clock: clock(), limits: { events: 1, bytes: 1 << 30, delayMs: 100 } });
    expect((await again.append(entry({ n: 4 }))).ok).toBe(true);
    expect(await reader.resume(ferret('oak'))).toEqual({
      ok: true,
      value: { sourceOffset: 400, version: { epoch: 1, seq: 4 } },
    });
    expect(await reader.resume(ferret('elm'))).toEqual({ ok: true, value: undefined });
  });

  test('a row or head that is not what the writer wrote is a typed failure, never a guess', async () => {
    const { db, reader } = await seeded(2);
    const original = db.page;
    db.page = async () => ({ ok: true, value: [{ epoch: 1, v: 'x' }] }) as never;
    expect(await reader.page(ferret('oak'), 1, 0)).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable record' },
    });
    db.page = original;
    db.read = async sql => ({ ok: true, value: sql.includes('tail_view') ? [{ epoch: -1 }] : [{ nope: 1 }] }) as never;
    expect(await reader.head(ferret('oak'))).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable head' },
    });
    expect(await reader.resume(ferret('oak'))).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable row' },
    });
  });

  test('a failure of the store comes back as it is', async () => {
    const { db, reader } = await seeded(1);
    db.read = async () => ({ ok: false, error: { kind: 'upgrading' } });
    db.page = async () => ({ ok: false, error: { kind: 'upgrading' } });
    expect(await reader.page(ferret('oak'), 1, 0)).toEqual({ ok: false, error: { kind: 'upgrading' } });
    expect(await reader.head(ferret('oak'))).toEqual({ ok: false, error: { kind: 'upgrading' } });
    expect(await reader.resume(ferret('oak'))).toEqual({ ok: false, error: { kind: 'upgrading' } });
  });

  test('an empty page whose head cannot be read passes that failure on', async () => {
    const { db, reader } = await seeded(1);
    db.read = async () => ({ ok: false, error: { kind: 'timeout' } });
    expect(await reader.page(ferret('oak'), 1, 5)).toEqual({ ok: false, error: { kind: 'timeout' } });
  });
});
