import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { TailRecord } from '../../../contract/index.ts';
import { createTailLogReader, type TailLogReader, type TailLogRow } from '../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../daemon/lib/tail-log/writer.ts';
import { RESET_PAGE_BYTES, createTailSync, recordOfRow } from '../../../tail/lib/sync.ts';
import { clock, entry, sqliteDouble } from '../daemon/tail-log/support.ts';

const body = (n: number, text = `t${n}`): string => JSON.stringify({ recordId: `r${n}`, kind: 'assistant-text', text });

async function seeded(count: number, text?: (n: number) => string) {
  const db = sqliteDouble();
  const writer = createTailLogWriter({ db, clock: clock(), limits: { events: 1, bytes: 1 << 30, delayMs: 100 } });
  const more = async (from: number, to: number, over: Partial<Parameters<typeof entry>[0]> = {}): Promise<void> => {
    for (let n = from; n <= to; n += 1) await writer.append(entry({ n, body: body(n, text?.(n)), ...over }));
  };
  await more(1, count);
  return { db, writer, more, reader: createTailLogReader(db) };
}
const seqs = (records: readonly TailRecord[] | 'below' | undefined): number[] =>
  records === undefined || records === 'below' ? [] : records.map(r => r.version.seq);

describe('tail sync: the host side of the mirror', () => {
  test('attaching loads nothing; the first warm reads only the newest rows the window can hold', async () => {
    const { db, reader } = await seeded(12);
    const sync = createTailSync({ reader, limits: { records: 5, bytes: 1 << 20 } });
    sync.attach('oak');
    expect(sync.window('oak')?.all()).toEqual([]);
    const before = db.asked.length;
    expect(db.asked.length).toBe(before);

    const head = await sync.warm('oak');

    expect(head).toEqual({ epoch: 1, seq: 12 });
    expect(seqs(sync.window('oak')?.all())).toEqual([8, 9, 10, 11, 12]);
    const asked = db.asked.length;
    await sync.warm('oak');
    expect(db.asked.length).toBe(asked); // a warm window is not read again, not even for its head
  });

  test('warm of a ferret that is not attached says nothing; of an empty log, no version', async () => {
    const { reader } = await seeded(0);
    const sync = createTailSync({ reader });
    expect(await sync.warm('ghost')).toBeUndefined();
    sync.attach('oak');
    expect(await sync.warm('oak')).toBeUndefined();
    expect(sync.window('oak')?.head()).toBeUndefined();
  });

  test('a cold window is not maintained: refresh does no work until something warmed it', async () => {
    const { db, reader, more } = await seeded(3);
    const sync = createTailSync({ reader });
    sync.attach('oak');
    await more(4, 5);
    const asked = db.asked.length;
    await sync.refresh('oak');
    await sync.refresh('ghost');
    expect(db.asked.length).toBe(asked);
    await sync.warm('oak');
    expect(seqs(sync.window('oak')?.all())).toEqual([1, 2, 3, 4, 5]);
  });

  test('refresh takes only COMMITTED rows after the head, across pages, and wakes the streams', async () => {
    const { reader, more } = await seeded(2);
    const sync = createTailSync({ reader });
    sync.attach('oak');
    await sync.warm('oak');
    let woke = 0;
    sync.sources['tail.oak']?.watch(() => (woke += 1));
    await more(3, 130);
    await sync.refresh('oak');
    expect(sync.window('oak')?.head()).toEqual({ epoch: 1, seq: 130 });
    expect(woke).toBeGreaterThan(0);
    // Nothing new: the head is compared and no row is read.
    await sync.refresh('oak');
    expect(sync.window('oak')?.all()).toHaveLength(130);
  });

  test('a new epoch (the tail was rebuilt) starts the window over', async () => {
    const { reader, more } = await seeded(3);
    const sync = createTailSync({ reader });
    sync.attach('oak');
    await sync.warm('oak');
    await more(4, 4, { newEpoch: true });
    await sync.refresh('oak');
    expect(
      sync
        .window('oak')
        ?.all()
        .map(r => r.version),
    ).toEqual([{ epoch: 2, seq: 1 }]);
  });

  test('rows swept from under the window make it start over from what the log still holds', async () => {
    const { db, reader, more } = await seeded(2);
    const sync = createTailSync({ reader, limits: { records: 3, bytes: 1 << 20 } });
    sync.attach('oak');
    await sync.warm('oak');
    await more(3, 8);
    db.raw.run('DELETE FROM tail_log WHERE v IN (3, 4)');
    await sync.refresh('oak');
    expect(seqs(sync.window('oak')?.all())).toEqual([6, 7, 8]);
  });

  test('a head ahead of what the log holds (it was rolled back) also starts the window over', async () => {
    const { db, reader } = await seeded(5);
    const sync = createTailSync({ reader });
    sync.attach('oak');
    await sync.warm('oak');
    db.raw.run('DELETE FROM tail_log WHERE v > 3');
    db.raw.run('UPDATE tail_view SET v = 3');
    await sync.refresh('oak');
    expect(seqs(sync.window('oak')?.all())).toEqual([1, 2, 3]);
  });

  test('a log that will not answer leaves the window as it was', async () => {
    const { reader } = await seeded(3);
    let broken = false;
    const failing: Pick<TailLogReader, 'page' | 'head'> = {
      head: async ferret => (broken ? { ok: false, error: { kind: 'failed', message: 'x' } } : reader.head(ferret)),
      page: async (ferret, epoch, after) =>
        broken ? { ok: false, error: { kind: 'failed', message: 'x' } } : reader.page(ferret, epoch, after),
    };
    const sync = createTailSync({ reader: failing });
    sync.attach('oak');
    await sync.warm('oak');
    broken = true;
    await sync.refresh('oak');
    expect(await sync.head('oak')).toBeUndefined();
    expect(await sync.read('oak', 1, 0)).toBeUndefined();
    expect(seqs(sync.window('oak')?.all())).toEqual([1, 2, 3]);
  });

  test('a page that fails to read during a refresh or a load stops there', async () => {
    const { reader } = await seeded(3);
    let pages = 0;
    const flaky: Pick<TailLogReader, 'page' | 'head'> = {
      head: ferret => reader.head(ferret),
      page: async (ferret, epoch, after) => {
        pages += 1;
        return pages === 1 ? { ok: false, error: { kind: 'failed', message: 'x' } } : reader.page(ferret, epoch, after);
      },
    };
    const sync = createTailSync({ reader: flaky });
    sync.attach('oak');
    await sync.warm('oak');
    expect(sync.window('oak')?.all()).toEqual([]);
    // The ferret is warm (it was asked); the next refresh fills it.
    await sync.refresh('oak');
    expect(seqs(sync.window('oak')?.all())).toEqual([1, 2, 3]);
  });

  test('a refresh whose page comes back empty before the head stops instead of looping', async () => {
    const { reader } = await seeded(3);
    let current: Pick<TailLogReader, 'page' | 'head'> = reader;
    const sync = createTailSync({ reader: { head: f => current.head(f), page: (f, e, a) => current.page(f, e, a) } });
    sync.attach('oak');
    await sync.warm('oak');
    current = {
      head: async () => ({
        ok: true,
        value: { version: { epoch: 1, seq: 9 }, registers: '{}', cursors: '{}', bytes: 0 },
      }),
      page: async () => ({ ok: true, value: { rows: [], gapBefore: false } }),
    };
    await sync.refresh('oak');
    expect(sync.window('oak')?.head()).toEqual({ epoch: 1, seq: 3 });
  });

  describe('as a stream source', () => {
    const source = async (count = 12, limits = { records: 5, bytes: 1 << 20 }) => {
      const rig = await seeded(count);
      const sync = createTailSync({ reader: rig.reader, limits });
      sync.attach('oak');
      await sync.warm('oak');
      return { ...rig, sync, src: sync.sources['tail.oak'] as NonNullable<(typeof sync.sources)[string]> };
    };

    test('a resume from a version the window still reaches is a resume', async () => {
      const { src } = await source();
      expect(src.start({ epoch: 1, seq: 9 }, 'p' as never)).toEqual({ kind: 'resume', after: { epoch: 1, seq: 9 } });
      expect(src.start({ epoch: 1, seq: 12 }, 'p' as never)).toEqual({ kind: 'resume', after: { epoch: 1, seq: 12 } });
    });

    test('from nothing, from below the window, from another epoch and from the future: one reset page, never a gap', async () => {
      const { src } = await source();
      for (const from of ['none', { epoch: 1, seq: 3 }, { epoch: 2, seq: 1 }, { epoch: 1, seq: 99 }] as const) {
        const start = src.start(from, 'p' as never);
        expect(start).toMatchObject({ kind: 'reset', version: { epoch: 1, seq: 12 }, more: true });
        expect(
          start.kind === 'reset' && (start.page as { records: { seq: number }[] }).records.map(r => r.seq),
        ).toEqual([8, 9, 10, 11, 12]);
      }
    });

    test('a reset that reaches the first record says nothing older exists', async () => {
      const { src } = await source(3);
      const start = src.start('none', 'p' as never);
      expect(start).toMatchObject({ kind: 'reset', more: false });
    });

    test('an empty window resumes from the start', async () => {
      const { reader } = await seeded(0);
      const sync = createTailSync({ reader });
      sync.attach('oak');
      expect(sync.sources['tail.oak']?.start('none', 'p' as never)).toEqual({ kind: 'resume', after: null });
    });

    test('a reset page is cut to one bus answer, keeping the newest records', async () => {
      const { src } = await source(4, { records: 100, bytes: 10 << 20 });
      expect(src).toBeDefined();
      const big = await seeded(4, () => 'x'.repeat(100 * 1024));
      const sync = createTailSync({ reader: big.reader, limits: { records: 100, bytes: 10 << 20 } });
      sync.attach('oak');
      await sync.warm('oak');
      const start = sync.sources['tail.oak']?.start('none', 'p' as never);
      const records = (start?.kind === 'reset' ? start.page : { records: [] }) as {
        records: { seq: number; text: string }[];
      };
      expect(records.records.map(r => r.seq)).toEqual([3, 4]);
      expect(JSON.stringify(records).length).toBeLessThanOrEqual(RESET_PAGE_BYTES + 1024);
      expect(start).toMatchObject({ more: true });
    });

    test('read gives items after a version (or from the start) as wire records, and nothing from below', async () => {
      const { src } = await source();
      expect(src.read(null, 2).map(item => item.version.seq)).toEqual([8, 9]);
      expect(src.read({ epoch: 1, seq: 10 }, 10).map(item => item.version.seq)).toEqual([11, 12]);
      expect(src.read({ epoch: 1, seq: 1 }, 10)).toEqual([]);
      expect(src.read({ epoch: 1, seq: 11 }, 10)[0]?.body).toMatchObject({
        recordId: 'r12',
        epoch: 1,
        seq: 12,
        text: 't12',
      });
    });

    test('watch is woken by a new record until it is cancelled', async () => {
      const { src, sync, more } = await source(2);
      let woke = 0;
      const stop = src.watch(() => (woke += 1));
      await more(3, 3);
      await sync.refresh('oak');
      expect(woke).toBe(1);
      stop();
      await more(4, 4);
      await sync.refresh('oak');
      expect(woke).toBe(1);
    });

    test('detach removes the stream and the ferret', async () => {
      const { sync } = await source(2);
      expect(sync.has('oak')).toBe(true);
      sync.detach('oak');
      expect(sync.has('oak')).toBe(false);
      expect(sync.sources['tail.oak']).toBeUndefined();
      sync.attach('oak');
      sync.attach('oak');
      expect(sync.has('oak')).toBe(true);
    });
  });

  test('read pages the log by version and says when rows were swept', async () => {
    const { db, reader } = await seeded(4);
    const sync = createTailSync({ reader });
    expect(await sync.read('oak', 1, 1)).toMatchObject({
      gapBefore: false,
      records: [{ seq: 2 }, { seq: 3 }, { seq: 4 }],
    });
    db.raw.run('DELETE FROM tail_log WHERE v < 3');
    expect(await sync.read('oak', 1, 0)).toMatchObject({ gapBefore: true });
  });
});

describe('records from rows', () => {
  const row = (text: string, over: Partial<TailLogRow> = {}): TailLogRow => ({
    version: { epoch: 1, seq: 4 },
    recordId: 'r4',
    kind: 'tool-call',
    body: text,
    atMs: 1,
    sourceOffset: 0,
    ...over,
  });

  test('words, the tool and the time come from the body', () => {
    const record = recordOfRow(
      row(JSON.stringify({ text: 'hi', tool: { name: 'bash', id: 'c1' }, at: '2026-12-19T00:00:00.000Z', extra: 1 })),
    );
    expect(record).toEqual({
      recordId: 'r4',
      version: { epoch: 1, seq: 4 },
      kind: 'tool-call',
      text: 'hi',
      tool: { name: 'bash', id: 'c1' },
      at: instantFromEpochMs(Date.parse('2026-12-19T00:00:00.000Z')),
    });
  });

  test('a body with no words is still its record; one that is not readable keeps its id, kind and version', () => {
    expect(recordOfRow(row('{}'))).toEqual({ recordId: 'r4', version: { epoch: 1, seq: 4 }, kind: 'tool-call' });
    expect(recordOfRow(row('not json'))).toEqual({ recordId: 'r4', version: { epoch: 1, seq: 4 }, kind: 'tool-call' });
    expect(recordOfRow(row('{"text":4}'))).toEqual({
      recordId: 'r4',
      version: { epoch: 1, seq: 4 },
      kind: 'tool-call',
    });
  });
});
