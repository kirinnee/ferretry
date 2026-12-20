import { describe, expect, test } from 'bun:test';
import type { TailEvent, TailRecord } from '../../../contract/index.ts';
import { WINDOW_LIMITS, createTailWindow } from '../../../tail/lib/window.ts';

const rec = (seq: number, over: Partial<TailRecord> = {}, epoch = 1): TailRecord => ({
  recordId: `r${epoch}.${seq}`,
  version: { epoch, seq },
  kind: 'assistant-text',
  text: `t${seq}`,
  ...over,
});

const seqsAfter = (records: readonly TailRecord[] | 'below'): number[] =>
  records === 'below' ? [] : records.map(r => r.version.seq);

describe('the tail window', () => {
  test('is empty until something is pushed: no head, no floor, nothing after anything', () => {
    const window = createTailWindow();
    expect(window.head()).toBeUndefined();
    expect(window.floor()).toBeUndefined();
    expect(window.after({ epoch: 1, seq: 0 }, 10)).toEqual([]);
    expect(window.all()).toEqual([]);
  });

  test('keeps records in version order and answers what is after a version, at most `max`', () => {
    const window = createTailWindow();
    for (const seq of [1, 2, 3, 4]) window.push(rec(seq));
    expect(window.head()).toEqual({ epoch: 1, seq: 4 });
    expect(window.floor()).toEqual({ epoch: 1, seq: 1 });
    expect(seqsAfter(window.after({ epoch: 1, seq: 2 }, 10))).toEqual([3, 4]);
    expect(seqsAfter(window.after({ epoch: 1, seq: 0 }, 2))).toEqual([1, 2]);
    expect(window.after({ epoch: 1, seq: 4 }, 10)).toEqual([]);
  });

  test('a repeat or an older record changes nothing and tells nobody', () => {
    const window = createTailWindow();
    const heard: TailEvent[] = [];
    window.subscribe(event => heard.push(event));
    window.push(rec(2));
    window.push(rec(2));
    window.push(rec(1));
    expect(window.all().map(r => r.version.seq)).toEqual([2]);
    expect(heard).toHaveLength(1);
  });

  test('holds at most its record count, dropping the oldest, and `after` then says it is below', () => {
    const window = createTailWindow({ records: 3, bytes: 1 << 20 });
    for (const seq of [1, 2, 3, 4, 5]) window.push(rec(seq));
    expect(window.all().map(r => r.version.seq)).toEqual([3, 4, 5]);
    expect(window.after({ epoch: 1, seq: 1 }, 10)).toBe('below');
    expect(seqsAfter(window.after({ epoch: 1, seq: 2 }, 10))).toEqual([3, 4, 5]);
  });

  test('holds at most its bytes, but never drops the newest record however large', () => {
    const window = createTailWindow({ records: 100, bytes: 1_000 });
    window.push(rec(1, { text: 'x'.repeat(600) }));
    window.push(rec(2, { text: 'y'.repeat(600) }));
    expect(window.all().map(r => r.version.seq)).toEqual([2]);
    window.push(rec(3, { text: 'z'.repeat(5_000) }));
    expect(window.all().map(r => r.version.seq)).toEqual([3]);
  });

  test('a record without words still costs something, so the byte bound is real', () => {
    const window = createTailWindow({ records: 1_000, bytes: 400 });
    for (const seq of [1, 2, 3, 4]) window.push(rec(seq, { text: undefined }));
    expect(window.all().length).toBeLessThan(4);
  });

  test('another epoch starts the window over and says so before the record', () => {
    const window = createTailWindow();
    window.push(rec(1));
    const heard: TailEvent[] = [];
    window.subscribe(event => heard.push(event));
    window.push(rec(1, {}, 2));
    expect(heard.map(event => event.type)).toEqual(['reset', 'record']);
    expect(heard[0]).toEqual({ type: 'reset', epoch: 2 });
    expect(window.all().map(r => r.recordId)).toEqual(['r2.1']);
    expect(window.after({ epoch: 1, seq: 1 }, 10)).toBe('below');
  });

  test('reset replaces everything: a reset, then each record of the new run', () => {
    const window = createTailWindow({ records: 2, bytes: 1 << 20 });
    window.push(rec(1));
    const heard: TailEvent[] = [];
    window.subscribe(event => heard.push(event));
    window.reset([rec(7), rec(8), rec(9)]);
    expect(heard.map(event => (event.type === 'reset' ? 'reset' : event.record.version.seq))).toEqual(['reset', 8, 9]);
    expect(window.head()).toEqual({ epoch: 1, seq: 9 });
  });

  test('resetting to nothing leaves an empty window that announces epoch 0', () => {
    const window = createTailWindow();
    const heard: TailEvent[] = [];
    window.subscribe(event => heard.push(event));
    window.reset([]);
    expect(heard).toEqual([{ type: 'reset', epoch: 0 }]);
    expect(window.head()).toBeUndefined();
  });

  test('a listener that throws never stops the others, and an unsubscribed one hears nothing more', () => {
    const window = createTailWindow();
    const heard: number[] = [];
    window.subscribe(() => {
      throw new Error('broken listener');
    });
    const stop = window.subscribe(event => event.type === 'record' && heard.push(event.record.version.seq));
    window.push(rec(1));
    stop();
    window.push(rec(2));
    expect(heard).toEqual([1]);
  });

  test("the default limits are S4's: 200 records or 256 KiB", () => {
    expect(WINDOW_LIMITS).toEqual({ records: 200, bytes: 256 * 1024 });
  });
});

describe('a window says whether it is followed', () => {
  test('whenUnfollowed fires once when the last subscriber leaves, never for a repeated unsubscribe, and not after it was taken back', () => {
    const window = createTailWindow();
    expect(window.followed()).toBe(false);
    let idle = 0;
    let taken = 0;
    window.whenUnfollowed(() => (idle += 1));
    window.whenUnfollowed(() => (taken += 1))();
    const a = window.subscribe(() => undefined);
    const b = window.subscribe(() => undefined);
    expect(window.followed()).toBe(true);
    a();
    a();
    expect(idle).toBe(0);
    b();
    b();
    expect(window.followed()).toBe(false);
    expect([idle, taken]).toEqual([1, 0]);
    const c = window.subscribe(() => undefined);
    c();
    expect(idle).toBe(1); // one-shot
  });
});
