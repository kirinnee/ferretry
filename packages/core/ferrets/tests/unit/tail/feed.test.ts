import { describe, expect, test } from 'bun:test';
import type { FerretId, TailEvent, TailRecord } from '../../../contract/index.ts';
import { FEED_QUEUE, createTailFeed } from '../../../tail/lib/feed.ts';
import { createTailWindow } from '../../../tail/lib/window.ts';

const oak = 'oak' as FerretId;
const rec = (seq: number, over: Partial<TailRecord> = {}, epoch = 1): TailRecord => ({
  recordId: `r${epoch}.${seq}`,
  version: { epoch, seq },
  kind: 'assistant-text',
  text: `t${seq}`,
  ...over,
});
const label = (event: TailEvent): string =>
  event.type === 'reset' ? `reset${event.epoch}` : `${event.record.version.seq}`;

/** Reads `count` events (or until the iterator ends). */
async function take(source: AsyncIterable<TailEvent>, count: number): Promise<TailEvent[]> {
  const out: TailEvent[] = [];
  if (count === 0) return out;
  for await (const event of source) {
    out.push(event);
    if (out.length === count) break;
  }
  return out;
}

const feedOf = (window = createTailWindow()) => ({
  window,
  feed: createTailFeed({ get: ferret => (ferret === 'oak' ? window : undefined) }),
});

describe('the tail feed', () => {
  test('an unknown ferret throws when it is read', async () => {
    const { feed } = feedOf();
    await expect(take(feed.subscribe('ghost' as FerretId, 'end'), 1)).rejects.toThrow();
  });

  test('from a version it yields what is newer, then each record as it is written', async () => {
    const { window, feed } = feedOf();
    for (const seq of [1, 2, 3]) window.push(rec(seq));
    const reading = take(feed.subscribe(oak, { epoch: 1, seq: 1 }), 4);
    await Promise.resolve();
    window.push(rec(4));
    window.push(rec(5));
    expect((await reading).map(label)).toEqual(['2', '3', '4', '5']);
  });

  test("from 'end' it yields nothing old", async () => {
    const { window, feed } = feedOf();
    window.push(rec(1));
    const reading = take(feed.subscribe(oak, 'end'), 1);
    await Promise.resolve();
    window.push(rec(2));
    expect((await reading).map(label)).toEqual(['2']);
  });

  test('a subscriber below the window is told to start over, then given what the window holds', async () => {
    const { window, feed } = feedOf(createTailWindow({ records: 2, bytes: 1 << 20 }));
    for (const seq of [1, 2, 3, 4]) window.push(rec(seq));
    expect((await take(feed.subscribe(oak, { epoch: 1, seq: 1 }), 3)).map(label)).toEqual(['reset1', '3', '4']);
    expect((await take(feed.subscribe(oak, { epoch: 9, seq: 9 }), 3)).map(label)).toEqual(['reset1', '3', '4']);
  });

  test('a new epoch in the window reaches a live subscriber as a reset, dropping what was waiting', async () => {
    const { window, feed } = feedOf();
    window.push(rec(1));
    const reading = take(feed.subscribe(oak, 'end'), 2);
    await Promise.resolve();
    window.push(rec(2));
    window.push(rec(1, {}, 2));
    expect((await reading).map(label)).toEqual(['reset2', '1']);
  });

  test('tool-result bodies are left out unless the subscriber asked for them', async () => {
    const { window, feed } = feedOf();
    window.push(rec(1, { kind: 'tool-result', text: 'a long body', tool: { name: 'bash', id: 'c' } }));
    const plain = await take(feed.subscribe(oak, { epoch: 1, seq: 0 }), 1);
    expect(plain[0]).toEqual({
      type: 'record',
      record: { recordId: 'r1.1', version: { epoch: 1, seq: 1 }, kind: 'tool-result', tool: { name: 'bash', id: 'c' } },
    });
    const full = await take(feed.subscribe(oak, { epoch: 1, seq: 0 }, { toolResultBodies: true }), 1);
    expect(full[0]).toMatchObject({ record: { text: 'a long body' } });
    window.push(rec(2));
    const other = await take(feed.subscribe(oak, { epoch: 1, seq: 1 }), 1);
    expect(other[0]).toMatchObject({ record: { text: 't2' } });
  });

  test('the iterable completes when the signal aborts, even while waiting, and a subscriber that is already aborted reads nothing', async () => {
    const { window, feed } = feedOf();
    window.push(rec(1));
    const controller = new AbortController();
    const reading = take(feed.subscribe(oak, 'end', { signal: controller.signal }), 5);
    await Promise.resolve();
    controller.abort();
    expect(await reading).toEqual([]);
    expect(await take(feed.subscribe(oak, { epoch: 1, seq: 0 }, { signal: controller.signal }), 5)).toEqual([]);
  });

  test('a subscriber that falls too far behind gets a reset and the window as it is, never an ever-growing queue', async () => {
    const { window, feed } = feedOf(createTailWindow({ records: 5, bytes: 1 << 20 }));
    const iterator = feed.subscribe(oak, 'end')[Symbol.asyncIterator]();
    const first = iterator.next();
    for (let seq = 1; seq <= FEED_QUEUE + 10; seq += 1) window.push(rec(seq));
    const last = String(FEED_QUEUE + 10);
    const heard: string[] = [];
    let next = await first;
    for (;;) {
      heard.push(label(next.value as TailEvent));
      if (heard.at(-1) === last) break;
      next = await iterator.next();
    }
    // The first thing it hears is the start-over; nothing between it and the newest record was queued twice.
    expect(heard[0]).toBe('reset1');
    expect(heard.length).toBeLessThan(FEED_QUEUE);
    await iterator.return?.(undefined);
  });
});
