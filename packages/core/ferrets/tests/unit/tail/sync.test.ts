import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { TailLogReader, TailLogRow } from '../../../daemon/lib/tail-log/reader.ts';
import { createTailLogReader } from '../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../daemon/lib/tail-log/writer.ts';
import { LIVE_TOPIC, type LiveWire } from '../../../tail/lib/api.ts';
import { createTailSync, recordOfRow } from '../../../tail/lib/sync.ts';
import { clock, entry, sqliteDouble } from '../daemon/tail-log/support.ts';

const body = (n: number, text = `t${n}`): string => JSON.stringify({ recordId: `r${n}`, kind: 'assistant-text', text });
const EPOCH = 7;

async function seeded(count: number) {
  const db = sqliteDouble();
  const writer = createTailLogWriter({ db, clock: clock(), limits: { events: 1, bytes: 1 << 30, delayMs: 100 } });
  const more = async (from: number, to: number, over: Partial<Parameters<typeof entry>[0]> = {}): Promise<void> => {
    for (let n = from; n <= to; n += 1) await writer.append(entry({ n, body: body(n), ...over }));
  };
  await more(1, count);
  return { db, writer, more, reader: createTailLogReader(db) };
}
/** What the live stream carries, as `ferret:seq`, from a version (the whole ring when none). */
const items = (
  sync: ReturnType<typeof createTailSync>,
  after: { epoch: number; seq: number } | null = null,
  max = 1_000,
) =>
  (sync.sources[LIVE_TOPIC]?.read(after, max) ?? []).map(item => {
    const body = item.body as LiveWire;
    return 'lost' in body ? `lost@${item.version.seq}` : `${body.ferretId}:${body.record.seq}`;
  });
const wire = (sync: ReturnType<typeof createTailSync>) =>
  sync.sources[LIVE_TOPIC] as NonNullable<(typeof sync.sources)[string]>;

describe('tail sync: the host side of the mirror', () => {
  test('attaching publishes nothing of what the log already holds; rows committed after are published once, in order', async () => {
    const { reader, more } = await seeded(3);
    const sync = createTailSync({ reader, epoch: EPOCH });
    sync.attach('oak', { epoch: 1, seq: 3 });
    await sync.refresh('oak');
    expect(items(sync)).toEqual([]);
    await more(4, 5);
    await sync.refresh('oak');
    await sync.refresh('oak'); // nothing new: nothing again
    expect(items(sync)).toEqual(['oak:4', 'oak:5']);
  });

  test('a ferret attached with an empty log publishes everything from its first row', async () => {
    const { reader, more } = await seeded(0);
    const sync = createTailSync({ reader, epoch: EPOCH });
    sync.attach('oak', undefined);
    await sync.refresh('oak'); // empty: nothing
    await more(1, 2);
    await sync.refresh('oak');
    expect(items(sync)).toEqual(['oak:1', 'oak:2']);
  });

  test('refresh of a ferret that is not attached does nothing; a second attach keeps what the first knew', async () => {
    const { reader, more } = await seeded(2);
    const sync = createTailSync({ reader, epoch: EPOCH });
    await sync.refresh('ghost');
    sync.attach('oak', { epoch: 1, seq: 2 });
    await more(3, 3);
    sync.attach('oak', undefined); // a repeat changes nothing
    await sync.refresh('oak');
    expect(items(sync)).toEqual(['oak:3']);
    expect(sync.has('oak')).toBe(true);
    expect(sync.has('ghost')).toBe(false);
  });

  test('a head is read page by page, even when the log answers fewer rows than a full page (a byte-limited page is not the end)', async () => {
    const { reader, more } = await seeded(0);
    const short: TailLogReader = {
      ...reader,
      page: async (ferret, epoch, after) => {
        const page = await reader.page(ferret, epoch, after);
        return page.ok ? { ok: true, value: { ...page.value, rows: page.value.rows.slice(0, 2) } } : page;
      },
    };
    const sync = createTailSync({ reader: short, epoch: EPOCH });
    sync.attach('oak', undefined);
    await more(1, 7);
    await sync.refresh('oak');
    expect(items(sync)).toEqual(['oak:1', 'oak:2', 'oak:3', 'oak:4', 'oak:5', 'oak:6', 'oak:7']);
    expect(sync.stale()).toEqual([]);
  });

  test('a read that fails, or an empty page before the head, leaves the ferret stale (tried again), never done', async () => {
    const { reader, more } = await seeded(0);
    let mode: 'ok' | 'fail-head' | 'fail-page' | 'empty-page' = 'fail-head';
    const flaky: TailLogReader = {
      ...reader,
      head: async ferret =>
        mode === 'fail-head' ? { ok: false, error: { kind: 'failed', message: 'x' } } : await reader.head(ferret),
      page: async (ferret, epoch, after) => {
        if (mode === 'fail-page') return { ok: false, error: { kind: 'failed', message: 'x' } };
        if (mode === 'empty-page') return { ok: true, value: { rows: [], gapBefore: false } };
        return await reader.page(ferret, epoch, after);
      },
    };
    const sync = createTailSync({ reader: flaky, epoch: EPOCH });
    sync.attach('oak', undefined);
    await more(1, 3);
    await sync.refresh('oak');
    expect(sync.stale()).toEqual(['oak']);
    mode = 'fail-page';
    await sync.refresh('oak');
    expect(sync.stale()).toEqual(['oak']);
    mode = 'empty-page';
    await sync.refresh('oak');
    expect(sync.stale()).toEqual(['oak']);
    mode = 'ok';
    await sync.refresh('oak');
    expect(sync.stale()).toEqual([]);
    expect(items(sync)).toEqual(['oak:1', 'oak:2', 'oak:3']);
  });

  test('refreshes that arrive while one runs are ONE more pass, not a chain', async () => {
    const { reader, more } = await seeded(0);
    let heads = 0;
    const counted: TailLogReader = {
      ...reader,
      head: async ferret => {
        heads += 1;
        return await reader.head(ferret);
      },
    };
    const sync = createTailSync({ reader: counted, epoch: EPOCH });
    sync.attach('oak', undefined);
    await more(1, 2);
    const all = Array.from({ length: 50 }, () => sync.refresh('oak'));
    await Promise.all(all);
    expect(heads).toBeLessThanOrEqual(2);
    expect(items(sync)).toEqual(['oak:1', 'oak:2']);
  });

  test('a detach during a pass stops it, and a detached ferret publishes nothing more', async () => {
    const { reader, more } = await seeded(0);
    const sync = createTailSync({ reader, epoch: EPOCH });
    sync.attach('oak', undefined);
    await more(1, 3);
    const running = sync.refresh('oak');
    sync.detach('oak');
    await running;
    expect(items(sync).length).toBeLessThanOrEqual(1);
    await sync.refresh('oak');
    expect(sync.has('oak')).toBe(false);
  });

  test('a new epoch (the tail was rebuilt) is published from its first row', async () => {
    const { db, reader } = await seeded(2);
    const sync = createTailSync({ reader, epoch: EPOCH });
    sync.attach('oak', { epoch: 1, seq: 2 });
    db.raw.run('UPDATE tail_log SET epoch = 2');
    db.raw.run('UPDATE tail_view SET epoch = 2');
    await sync.refresh('oak');
    const epochs = (sync.sources[LIVE_TOPIC]?.read(null, 10) ?? []).map(item => {
      const body = item.body as LiveWire;
      return 'lost' in body ? -1 : body.record.epoch;
    });
    expect(epochs).toEqual([2, 2]);
  });
});

describe('tail sync: the live stream', () => {
  const small = async (ring = { items: 3, bytes: 1 << 20 }) => {
    const { reader, more } = await seeded(0);
    const sync = createTailSync({ reader, epoch: EPOCH, ring });
    sync.attach('oak', undefined);
    return { sync, more };
  };

  test('a follower that opens from nothing starts at what is there now; from a version the ring still holds, it resumes', async () => {
    const { sync, more } = await small();
    await more(1, 2);
    await sync.refresh('oak');
    expect(wire(sync).start('none', 'daemon')).toEqual({ kind: 'resume', after: { epoch: EPOCH, seq: 2 } });
    expect(wire(sync).start({ epoch: EPOCH, seq: 1 }, 'daemon')).toEqual({
      kind: 'resume',
      after: { epoch: EPOCH, seq: 1 },
    });
    expect(wire(sync).start({ epoch: EPOCH, seq: 2 }, 'daemon')).toEqual({
      kind: 'resume',
      after: { epoch: EPOCH, seq: 2 },
    });
  });

  test('another start of the host, a version from the future, or one below the ring: ONE empty reset, which says "you missed items"', async () => {
    const { sync, more } = await small();
    await more(1, 6);
    await sync.refresh('oak'); // ring keeps 4..6
    const reset = { kind: 'reset' as const, version: { epoch: EPOCH, seq: 6 }, page: { records: [] }, more: false };
    expect(wire(sync).start({ epoch: EPOCH + 1, seq: 5 }, 'daemon')).toEqual(reset);
    expect(wire(sync).start({ epoch: EPOCH, seq: 99 }, 'daemon')).toEqual(reset);
    expect(wire(sync).start({ epoch: EPOCH, seq: 1 }, 'daemon')).toEqual(reset);
    expect(wire(sync).start({ epoch: EPOCH, seq: 3 }, 'daemon')).toEqual({
      kind: 'resume',
      after: { epoch: EPOCH, seq: 3 },
    });
  });

  test('read gives the items after a version, at most max; from the start when none; nothing for another start or at the top', async () => {
    const { sync, more } = await small({ items: 10, bytes: 1 << 20 });
    expect(items(sync)).toEqual([]);
    await more(1, 4);
    await sync.refresh('oak');
    expect(items(sync)).toEqual(['oak:1', 'oak:2', 'oak:3', 'oak:4']);
    expect(items(sync, { epoch: EPOCH, seq: 2 })).toEqual(['oak:3', 'oak:4']);
    expect(items(sync, { epoch: EPOCH, seq: 1 }, 2)).toEqual(['oak:2', 'oak:3']);
    expect(items(sync, { epoch: EPOCH, seq: 4 })).toEqual([]);
    expect(items(sync, { epoch: EPOCH + 1, seq: 0 })).toEqual([]);
  });

  test('the ring is bounded by count and by bytes: the oldest go, and the newest always stays', async () => {
    const byCount = await small({ items: 3, bytes: 1 << 20 });
    await byCount.more(1, 8);
    await byCount.sync.refresh('oak');
    expect(items(byCount.sync, { epoch: EPOCH, seq: 5 })).toEqual(['oak:6', 'oak:7', 'oak:8']);
    const byBytes = await small({ items: 1_000, bytes: 1 });
    await byBytes.more(1, 4);
    await byBytes.sync.refresh('oak');
    expect(items(byBytes.sync, { epoch: EPOCH, seq: 3 })).toEqual(['oak:4']);
  });

  test('a follower that fell below the ring is handed a lost marker, never an empty read', async () => {
    const { sync, more } = await small();
    await more(1, 8);
    await sync.refresh('oak'); // ring keeps 6..8, versions 6..8
    expect(items(sync, { epoch: EPOCH, seq: 2 })).toEqual(['lost@6']);
    // after the marker (version 6) it carries on with what follows
    expect(items(sync, { epoch: EPOCH, seq: 6 })).toEqual(['oak:7', 'oak:8']);
  });

  test('watch is woken by each published row until it is cancelled', async () => {
    const { sync, more } = await small();
    let woke = 0;
    const stop = wire(sync).watch(() => (woke += 1));
    await more(1, 2);
    await sync.refresh('oak');
    expect(woke).toBe(2);
    stop();
    await more(3, 3);
    await sync.refresh('oak');
    expect(woke).toBe(2);
  });
});

describe('tail sync: reading the log by version', () => {
  test('read pages the log by version and says when rows were swept', async () => {
    const { db, reader } = await seeded(4);
    const sync = createTailSync({ reader, epoch: EPOCH });
    expect(await sync.read('oak', 1, 1)).toMatchObject({
      gapBefore: false,
      records: [{ seq: 2 }, { seq: 3 }, { seq: 4 }],
    });
    db.raw.run('DELETE FROM tail_log WHERE v < 3');
    expect(await sync.read('oak', 1, 0)).toMatchObject({ gapBefore: true });
  });

  test('a log that will not answer is no answer: read says nothing, head says it could not be read (never "empty")', async () => {
    const { reader } = await seeded(2);
    const broken: TailLogReader = {
      ...reader,
      head: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
      page: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
    };
    const sync = createTailSync({ reader: broken, epoch: EPOCH });
    expect(await sync.read('oak', 1, 0)).toBeUndefined();
    expect(await sync.head('oak')).toMatchObject({ ok: false, error: 'log-unreadable' });
    const throwing = createTailSync({
      reader: { ...reader, head: () => Promise.reject(new Error('disk')) },
      epoch: EPOCH,
    });
    expect(await throwing.head('oak')).toMatchObject({ ok: false });
    expect(await createTailSync({ reader, epoch: EPOCH }).head('oak')).toEqual({
      ok: true,
      value: { epoch: 1, seq: 2 },
    });
    expect(await createTailSync({ reader, epoch: EPOCH }).head('nobody')).toEqual({ ok: true, value: undefined });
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

  test('while the masks are away the live stream says nothing and keeps its place; when they return it is woken and says it all', async () => {
    const { reader, more } = await seeded(0);
    let ready = true;
    const sync = createTailSync({ reader, epoch: EPOCH, ready: () => ready });
    sync.attach('oak', undefined);
    await more(1, 2);
    await sync.refresh('oak');
    expect(items(sync)).toEqual(['oak:1', 'oak:2']);
    ready = false;
    expect(items(sync)).toEqual([]);
    let woken = 0;
    const stop = wire(sync).watch(() => {
      woken += 1;
    });
    sync.wake();
    expect(woken).toBe(1);
    ready = true;
    sync.wake();
    expect(woken).toBe(2);
    expect(items(sync)).toEqual(['oak:1', 'oak:2']);
    stop();
    sync.wake();
    expect(woken).toBe(2);
  });

  test('the row contract fields come from the body, each on its own: one that does not fit is left out and the row stays', () => {
    const place = { via: 'transcript', identity: '0123456789abcdef', offset: 5, length: 9 };
    expect(
      recordOfRow(
        row(
          JSON.stringify({
            text: 'x',
            by: 'ferretry',
            source: place,
            clipped: 99,
            images: ['image/png'],
            failed: true,
          }),
        ),
      ),
    ).toMatchObject({ by: 'ferretry', source: place, clipped: 99, images: ['image/png'], failed: true });
    expect(recordOfRow(row(JSON.stringify({ text: 'x', sent: { key: 'send-1', via: 'transcript' } })))).toMatchObject({
      sent: { key: 'send-1', via: 'transcript' },
    });
    const odd = recordOfRow(
      row(
        JSON.stringify({
          text: 'x',
          by: 4,
          source: { via: 'transcript', offset: -1, length: 1 },
          clipped: 'a',
          images: [1],
          failed: false,
          app: 7,
          sent: { key: 4 },
        }),
      ),
    );
    expect(odd).toEqual({ recordId: 'r4', version: { epoch: 1, seq: 4 }, kind: 'tool-call', text: 'x' });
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
