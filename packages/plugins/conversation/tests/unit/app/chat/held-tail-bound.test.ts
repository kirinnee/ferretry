import { describe, expect, test } from 'bun:test';
import { newestHeldTail } from '../../../../app/chat/held-tail.ts';
import type { LogPage } from '../../../../app/chat/transcript-history.ts';

/** What a returning chat holds again is a tail's size, cut where a record begins, never the whole joined history. */

/** `count` one-line events; `perRecord` events share one record offset (a message with thinking, text and a tool call). */
const page = (count: number, perRecord = 1): LogPage => {
  const lines: string[] = [];
  const offsets: number[] = [];
  for (let at = 0; at < count; at += 1) {
    lines.push(`[10:00:00] assistant/message: event ${at}`);
    offsets.push(1_000 + Math.floor(at / perRecord) * 100);
  }
  return { log: lines.join('\n'), start: offsets[0] ?? 0, end: 1_000 + count * 100, file: 'f1', offsets };
};

describe('newestHeldTail', () => {
  test('a tail within the bound is held as it is', () => {
    const small = page(10);
    expect(newestHeldTail(small, 200)).toBe(small);
  });

  test('a tail past the bound keeps its newest events, begins at a record, and says where', () => {
    const big = page(500);
    const kept = newestHeldTail(big, 200);
    expect(kept?.log.split('\n')).toHaveLength(200);
    expect(kept?.log.startsWith('[10:00:00] assistant/message: event 300')).toBe(true);
    expect(kept?.offsets).toHaveLength(200);
    expect(kept?.start).toBe(1_000 + 300 * 100);
    expect(kept?.end).toBe(big.end);
    expect(kept?.file).toBe('f1');
  });

  test('a cut never splits a record: it moves back to the first event of the record it fell in', () => {
    const big = page(500, 4);
    const kept = newestHeldTail(big, 202);
    expect(kept?.offsets?.[0]).toBe(kept?.start);
    expect(kept?.offsets).toHaveLength(204);
    expect(kept?.start).toBe(1_000 + Math.floor(298 / 4) * 4 * 25);
  });

  test('a tail that cannot be cut safely is not held at all', () => {
    const { offsets: _offsets, ...bare } = page(500);
    expect(newestHeldTail(bare as LogPage, 200)).toBeUndefined();
    expect(newestHeldTail({ ...page(500), offsets: [1, 2, 3] }, 200)).toBeUndefined();
  });

  test('continuation lines of an event stay with it', () => {
    const big = page(300);
    const withBody: LogPage = {
      ...big,
      log: big.log.replace('event 150', 'event 150\n    second line\n    third line'),
    };
    const kept = newestHeldTail(withBody, 100);
    expect(kept?.log.split('\n')).toHaveLength(100);
    expect(kept?.log).not.toContain('second line');
    const wider = newestHeldTail(withBody, 160);
    expect(wider?.log).toContain('third line');
    expect(wider?.log.split('\n')).toHaveLength(162);
  });
});
