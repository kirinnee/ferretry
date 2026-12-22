import { describe, expect, test } from 'bun:test';
import { createTailLogReader } from '../../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, entry, ferret, sqliteDouble } from './support.ts';

const ID = 'a'.repeat(16);

/** `count` records, one per line of 100 bytes in one file. The store will not carry a page of more than `fits` rows. */
async function limited(count: number, fits: number, places: (n: number) => number = n => (n - 1) * 100) {
  const db = sqliteDouble();
  const writer = createTailLogWriter({ db, clock: clock(), limits: { events: 100, bytes: 1 << 30, delayMs: 100 } });
  const writes: Promise<unknown>[] = [];
  for (let n = 1; n <= count; n += 1)
    writes.push(writer.append(entry({ n, body: JSON.stringify({ n }), place: { identity: ID, start: places(n) } })));
  await writer.flush();
  await Promise.all(writes);
  const page = db.page;
  db.page = async (sql, params) =>
    Number(params?.at(-1)) > fits && /LIMIT \?/u.test(sql)
      ? { ok: false, error: { kind: 'too-large', bytes: 9, cap: 1 } }
      : await page(sql, params);
  return { db, reader: createTailLogReader(db) };
}
const seqs = (rows: readonly { readonly version: { readonly seq: number } }[]): number[] =>
  rows.map(row => row.version.seq);

describe('reading DOWN after the worker made the page smaller (review point 1)', () => {
  test('`after`: a page cut by bytes is `more` while newer rows exist, never `head`', async () => {
    const { reader } = await limited(30, 4);
    const page = await reader.after(ferret('oak'), { epoch: 1, seq: 0 }, 20);
    if (!page.ok) throw new Error('refused');
    // 21 rows asked, the store halves to 10, 5, then 2: a page cut by BYTES, with 28 rows left.
    expect(seqs(page.value.rows)).toEqual([1, 2]);
    expect(page.value.above).toBe('more');
    // Walking on by the last version reaches the end, row by row once, and only the true end says `head`.
    const seen: number[] = [];
    let at = 0;
    for (let guard = 0; guard < 20; guard += 1) {
      const next = await reader.after(ferret('oak'), { epoch: 1, seq: at }, 20);
      if (!next.ok) throw new Error('refused');
      seen.push(...seqs(next.value.rows));
      at = next.value.rows.at(-1)?.version.seq ?? at;
      if (next.value.above === 'head') break;
    }
    expect(seen).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  test('`after`: a page cut by bytes that ends at the newest row says `head`; one that does not, `more`', async () => {
    const { reader } = await limited(30, 4);
    // 21 asked, halved to 10, 5, 2: rows 29 and 30, the newest: nothing lies beyond.
    const page = await reader.after(ferret('oak'), { epoch: 1, seq: 28 }, 20);
    expect(page.ok && { rows: seqs(page.value.rows), above: page.value.above }).toEqual({
      rows: [29, 30],
      above: 'head',
    });
    const mid = await reader.after(ferret('oak'), { epoch: 1, seq: 27 }, 20);
    expect(mid.ok && { rows: seqs(mid.value.rows), above: mid.value.above }).toEqual({
      rows: [28, 29],
      above: 'more',
    });
  });

  test('`around`: rows above stop for bytes: `more`, not `head`', async () => {
    const { reader } = await limited(30, 4);
    const found = await reader.around(ferret('oak'), ID, 9 * 100, 2, 12);
    if (!found.ok) throw new Error('refused');
    expect(found.value.hit).toBe('r10');
    expect(seqs(found.value.rows).slice(0, 3)).toEqual([8, 9, 10]);
    expect(seqs(found.value.rows).at(-1)).toBeLessThan(30);
    expect(found.value.above).toBe('more');
  });
});

describe('around: the whole line at the place is the hit (review point 4)', () => {
  /** Rows 3 and 4 are one line (both start at 200); the rest are one line each. */
  const sameLine = (n: number): number => ((n === 4 ? 3 : n) - 1) * 100;

  test('two rows of one line and after=0: both come, `above` says what lies beyond them', async () => {
    const { reader } = await limited(10, 50, sameLine);
    const found = await reader.around(ferret('oak'), ID, 200, 1, 0);
    if (!found.ok) throw new Error('refused');
    expect(found.value.hit).toBe('r3');
    expect(seqs(found.value.rows)).toEqual([2, 3, 4]);
    expect(found.value.above).toBe('more');
    const end = await limited(4, 50, sameLine);
    const last = await end.reader.around(ferret('oak'), ID, 200, 1, 0);
    expect(last.ok && { rows: seqs(last.value.rows), above: last.value.above }).toEqual({
      rows: [2, 3, 4],
      above: 'head',
    });
  });

  test('the neighbour limit counts rows AFTER the group, not the group itself', async () => {
    const { reader } = await limited(10, 50, sameLine);
    const found = await reader.around(ferret('oak'), ID, 200, 1, 2);
    expect(found.ok && seqs(found.value.rows)).toEqual([2, 3, 4, 5, 6]);
  });

  test('a group the store will not carry whole is cut: `above` is `more` and no neighbour above is given', async () => {
    const db = sqliteDouble();
    const writer = createTailLogWriter({ db, clock: clock(), limits: { events: 100, bytes: 1 << 30, delayMs: 100 } });
    const writes = [1, 2, 3, 4, 5].map(n =>
      writer.append(entry({ n, place: { identity: ID, start: n <= 4 ? 0 : 100 } })),
    );
    await writer.flush();
    await Promise.all(writes);
    const page = db.page;
    db.page = async (sql, params) =>
      Number(params?.at(-1)) > 2 && /LIMIT \?/u.test(sql)
        ? { ok: false, error: { kind: 'too-large', bytes: 9, cap: 1 } }
        : await page(sql, params);
    const found = await createTailLogReader(db).around(ferret('oak'), ID, 0, 1, 3);
    if (!found.ok) throw new Error('refused');
    expect(found.value.hit).toBe('r1');
    // 51 asked, halved 25, 12, 6, 3, then 1 fits: the first row of the line, with three more of it unsaid.
    expect(seqs(found.value.rows)).toEqual([1]);
    expect(found.value.above).toBe('more');
  });
});
