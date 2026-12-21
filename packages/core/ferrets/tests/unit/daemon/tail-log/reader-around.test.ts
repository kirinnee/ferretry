import { describe, expect, test } from 'bun:test';
import { createTailLogReader } from '../../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, entry, ferret, sqliteDouble } from './support.ts';

const ID = 'a'.repeat(16);
const OTHER = 'b'.repeat(16);

/** `count` records, one per line of 100 bytes: record n starts at (n - 1) * 100 in the file `identity` (every row keeps its place). */
async function filed(count: number, identity = ID, files = 1) {
  const db = sqliteDouble();
  const writer = createTailLogWriter({ db, clock: clock(), limits: { events: 100, bytes: 1 << 30, delayMs: 100 } });
  const writes: Promise<unknown>[] = [];
  for (let file = 0; file < files; file += 1)
    for (let n = 1; n <= count; n += 1)
      writes.push(
        writer.append(
          entry({
            n: file * count + n,
            body: JSON.stringify({ text: `line ${n} of file ${file}` }),
            place: { identity: file === 0 ? identity : `${file}`.repeat(16).slice(0, 16), start: (n - 1) * 100 },
          }),
        ),
      );
  await writer.flush();
  await Promise.all(writes);
  return { db, writer, reader: createTailLogReader(db) };
}
const seqs = (rows: readonly { readonly version: { readonly seq: number } }[]): number[] =>
  rows.map(row => row.version.seq);

describe('the tail log reader: the rows around a place in a transcript', () => {
  test('the line that STARTS at an offset of a file, and its neighbours, oldest first', async () => {
    const { reader } = await filed(60);
    const found = await reader.around(ferret('oak'), ID, 29 * 100, 3, 2);
    if (!found.ok) throw new Error('refused');
    expect(found.value.hit).toBe('r30');
    expect(seqs(found.value.rows)).toEqual([27, 28, 29, 30, 31, 32]);
    expect(found.value.below).toBe('more');
    expect(found.value.above).toBe('more');
  });

  test('the ends of the log: the first row has nothing below, the newest has nothing above', async () => {
    const { reader } = await filed(10);
    const first = await reader.around(ferret('oak'), ID, 0, 5, 2);
    expect(first.ok && { hit: first.value.hit, below: first.value.below, rows: seqs(first.value.rows) }).toEqual({
      hit: 'r1',
      below: 'start',
      rows: [1, 2, 3],
    });
    const last = await reader.around(ferret('oak'), ID, 900, 1, 5);
    expect(last.ok && { hit: last.value.hit, above: last.value.above, rows: seqs(last.value.rows) }).toEqual({
      hit: 'r10',
      above: 'head',
      rows: [9, 10],
    });
  });

  test('a place that is not in the log, a file that is not this one, and a ferret with none, find no hit and say nothing else', async () => {
    const { reader } = await filed(5);
    for (const [name, identity, offset] of [
      ['an offset no line starts at', ID, 50],
      ['an offset past the file', ID, 99_999],
      ['another file of the same length', OTHER, 100],
    ] as const) {
      const found = await reader.around(ferret('oak'), identity, offset, 3, 3);
      expect([name, found.ok && found.value]).toEqual([
        name,
        { rows: [], hit: undefined, below: 'start', above: 'head' },
      ]);
    }
    expect(await reader.around(ferret('elm'), ID, 0, 3, 3)).toEqual({
      ok: true,
      value: { rows: [], hit: undefined, below: 'start', above: 'head' },
    });
  });

  test('twenty files of the same length: the same offsets come again in each, and only the named file is found', async () => {
    const { reader, db } = await filed(40, ID, 20);
    const ids = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].map(file => file.repeat(16).slice(0, 16));
    for (const [index, identity] of ids.entries()) {
      const found = await reader.around(ferret('oak'), identity, 7 * 100, 1, 1);
      expect(found.ok && found.value.hit).toBe(`r${(index + 1) * 40 + 8}`);
    }
    // The index answers it: one search by (ferret, identity, start), nothing scanned.
    const sql = db.asked.find(asked => asked.includes('src_start')) ?? '';
    const plan = db.raw.query(`EXPLAIN QUERY PLAN ${sql}`).all('oak', ID, 700, 51) as { detail: string }[];
    expect(plan.map(step => step.detail)).toContainEqual(
      expect.stringMatching(
        /SEARCH tail_log USING INDEX tail_log_place \(ferret=\? AND src_identity=\? AND src_start=\?\)/u,
      ),
    );
    expect(plan.some(step => /SCAN tail_log|TEMP B-TREE/.test(step.detail))).toBe(false);
  });

  test('a line that gave several rows: the hit is the first of them, and the records hold them all', async () => {
    const db = sqliteDouble();
    const writer = createTailLogWriter({ db, clock: clock(), limits: { events: 100, bytes: 1 << 30, delayMs: 100 } });
    const place = { identity: ID, start: 0 };
    const writes = [1, 2, 3].map(n =>
      writer.append(entry({ n, place: n === 3 ? { identity: ID, start: 80 } : place })),
    );
    await writer.flush();
    await Promise.all(writes);
    const found = await createTailLogReader(db).around(ferret('oak'), ID, 0, 1, 5);
    expect(found.ok && { hit: found.value.hit, rows: seqs(found.value.rows) }).toEqual({ hit: 'r1', rows: [1, 2, 3] });
  });

  test('a row too big to carry stands in without its body; a failure of the store comes back as it is', async () => {
    const { db, reader } = await filed(5);
    const page = db.page;
    db.page = async (sql, params) =>
      sql.includes('src_start')
        ? { ok: false, error: { kind: 'too-large', bytes: 9, cap: 1 } }
        : await page(sql, params);
    const hit = await reader.around(ferret('oak'), ID, 200, 1, 1);
    expect(hit.ok && hit.value.rows.map(row => [row.recordId, row.oversize])).toContainEqual(['r3', true]);
    db.page = page;
    db.page = async (sql, params) =>
      /AND \(epoch, v\) > /.test(sql) && Number(params?.at(-1)) <= 2
        ? { ok: false, error: { kind: 'too-large', bytes: 9, cap: 1 } }
        : await page(sql, params);
    const tooBig = await reader.around(ferret('oak'), ID, 100, 1, 1);
    expect(tooBig.ok && tooBig.value.rows.map(row => [row.recordId, row.oversize ?? false])).toEqual([
      ['r1', false],
      ['r2', false],
      ['r3', true],
    ]);
    db.page = async () => ({ ok: true, value: [{ nope: 1 }] }) as never;
    expect(await reader.around(ferret('oak'), ID, 200, 1, 1)).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'the tail log has an unreadable record' },
    });
    db.page = async () => ({ ok: false, error: { kind: 'upgrading' } });
    expect(await reader.around(ferret('oak'), ID, 200, 1, 1)).toEqual({ ok: false, error: { kind: 'upgrading' } });
    db.page = page;
    db.read = async () => ({ ok: false, error: { kind: 'timeout' } });
    expect(await reader.around(ferret('oak'), ID, 200, 1, 1)).toEqual({ ok: false, error: { kind: 'timeout' } });
  });
});

describe('the tail log reader: the rows AFTER a version', () => {
  test('the next rows above, oldest first, at most 50; `more` while newer ones exist, `head` at the newest', async () => {
    const { reader } = await filed(120);
    const first = await reader.after(ferret('oak'), { epoch: 1, seq: 10 }, 50);
    expect(first.ok && seqs(first.value.rows)).toEqual(Array.from({ length: 50 }, (_, i) => 11 + i));
    expect(first.ok && first.value.above).toBe('more');
    const last = await reader.after(ferret('oak'), { epoch: 1, seq: 100 }, 500);
    expect(last.ok && seqs(last.value.rows)).toEqual(Array.from({ length: 20 }, (_, i) => 101 + i));
    expect(last.ok && last.value.above).toBe('head');
    expect(await reader.after(ferret('oak'), { epoch: 1, seq: 120 }, 5)).toEqual({
      ok: true,
      value: { rows: [], above: 'head' },
    });
  });

  test('a page crosses an epoch, in order, each row once; the plan walks the unique index forwards', async () => {
    const { db, reader, writer } = await filed(3);
    const more = [writer.append(entry({ n: 4, newEpoch: true })), writer.append(entry({ n: 5 }))];
    await writer.flush();
    await Promise.all(more);
    const page = await reader.after(ferret('oak'), { epoch: 1, seq: 2 }, 50);
    expect(page.ok && page.value.rows.map(row => `${row.version.epoch}.${row.version.seq}`)).toEqual([
      '1.3',
      '2.1',
      '2.2',
    ]);
    const sql = db.asked.find(asked => asked.includes('(epoch, v) > (?, ?)')) ?? '';
    const plan = db.raw.query(`EXPLAIN QUERY PLAN ${sql}`).all('oak', 1, 2, 50) as { detail: string }[];
    expect(plan.map(step => step.detail)).toContainEqual(
      expect.stringMatching(
        /SEARCH tail_log USING INDEX sqlite_autoindex_tail_log_1 \(ferret=\? AND \(epoch,v\)>\(\?,\?\)\)/u,
      ),
    );
    expect(plan.some(step => /SCAN tail_log|TEMP B-TREE/.test(step.detail))).toBe(false);
  });

  test('a failure of the store comes back as it is', async () => {
    const { db, reader } = await filed(3);
    db.page = async () => ({ ok: false, error: { kind: 'upgrading' } });
    expect(await reader.after(ferret('oak'), { epoch: 1, seq: 1 }, 5)).toEqual({
      ok: false,
      error: { kind: 'upgrading' },
    });
  });
});

describe('the tail log reader: the rows around one record by its id (a search hit)', () => {
  test('the record, `before` rows below it and `after` above, oldest first', async () => {
    const { reader } = await filed(60);
    const found = await reader.aroundRecord(ferret('oak'), 'r30', 3, 2);
    if (!found.ok) throw new Error('refused');
    expect(found.value.hit).toBe('r30');
    expect(seqs(found.value.rows)).toEqual([27, 28, 29, 30, 31, 32]);
    expect(found.value.below).toBe('more');
    expect(found.value.above).toBe('more');
  });

  test('the ends of the log: the first row has nothing below, the newest has nothing above', async () => {
    const { reader } = await filed(10);
    const first = await reader.aroundRecord(ferret('oak'), 'r1', 5, 2);
    expect(first.ok && { hit: first.value.hit, below: first.value.below, rows: seqs(first.value.rows) }).toEqual({
      hit: 'r1',
      below: 'start',
      rows: [1, 2, 3],
    });
    const last = await reader.aroundRecord(ferret('oak'), 'r10', 1, 5);
    expect(last.ok && { hit: last.value.hit, above: last.value.above, rows: seqs(last.value.rows) }).toEqual({
      hit: 'r10',
      above: 'head',
      rows: [9, 10],
    });
  });

  test('a record id the log never stored finds no hit and no rows, never the nearest row; so does another ferret', async () => {
    const { reader } = await filed(5);
    for (const [name, who, id] of [
      ['an unknown id', 'oak', 'r99'],
      ['an id of another ferret', 'elm', 'r3'],
    ] as const) {
      const found = await reader.aroundRecord(ferret(who), id, 3, 3);
      expect([name, found.ok && found.value]).toEqual([
        name,
        { rows: [], hit: undefined, below: 'start', above: 'head' },
      ]);
    }
  });

  test('it reads through the version index and the id index only', async () => {
    const { reader, db } = await filed(20);
    db.askedWith.length = 0;
    await reader.aroundRecord(ferret('oak'), 'r10', 3, 3);
    expect(db.askedWith.length).toBeGreaterThan(0);
    for (const { sql, params } of db.askedWith) {
      const plan = db.raw.query(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as { detail: string }[];
      const text = plan.map(step => step.detail).join(' | ');
      expect([sql.slice(0, 50), /SCAN tail_log(?! USING)/u.test(text)]).toEqual([sql.slice(0, 50), false]);
    }
  });
});
