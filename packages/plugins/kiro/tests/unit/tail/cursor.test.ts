import { describe, expect, it } from 'bun:test';
import { decodeCursor, encodeCursor, fileFingerprint, MAX_ASKING, usableToken } from '../../../tail/lib/cursor.ts';
import { splitLines } from '../../../tail/lib/lines.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('Kiro tail: lines', () => {
  it('splits whole lines with their offsets and leaves a partial last line unconsumed', () => {
    const out = splitLines(bytes('one\n\n  \ntwo\npart'));
    expect<unknown>(out.lines).toEqual([
      { text: 'one', offset: 0 },
      { text: 'two', offset: 8 },
    ]);
    expect(out.consumed).toBe(12);
  });

  it('consumes nothing when there is no newline yet', () => {
    expect<unknown>(splitLines(bytes('half a line'))).toEqual({ lines: [], consumed: 0 });
  });
});

describe('Kiro tail: cursor', () => {
  it('round-trips the position, the open turn and the open questions', () => {
    const cursor = {
      file: fileFingerprint('/demo/messages.jsonl'),
      offset: 120,
      skipped: 3,
      turn: 'turn-1',
      asking: ['ask-1:1'],
    };
    expect<unknown>(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it('round-trips a cursor with no turn open', () => {
    const cursor = { file: '0123abcd', offset: 0, skipped: 0, asking: [] };
    expect<unknown>(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it('keeps only the newest open questions', () => {
    const asking = Array.from({ length: MAX_ASKING + 4 }, (_, index) => `ask-${index}`);
    const held = decodeCursor(encodeCursor({ file: '0123abcd', offset: 1, skipped: 0, asking }));
    expect(held?.asking).toEqual(asking.slice(-MAX_ASKING));
  });

  it('reads no cursor from nothing, from text that is not JSON, or from another shape', () => {
    expect(decodeCursor(undefined)).toBeUndefined();
    expect(decodeCursor('not json')).toBeUndefined();
    expect(decodeCursor('{"v":2}')).toBeUndefined();
    expect(decodeCursor('{"v":1,"f":"zz","o":0,"k":0,"t":null,"q":[]}')).toBeUndefined();
  });

  it('tells two file names apart and keeps no name', () => {
    expect(fileFingerprint('/a/messages.jsonl')).not.toBe(fileFingerprint('/b/messages.jsonl'));
    expect(fileFingerprint('/a/messages.jsonl')).toMatch(/^[0-9a-f]{8}$/u);
  });

  it('keeps ids that are bounded tokens and nothing else', () => {
    expect(usableToken('run_command-1:2')).toBe('run_command-1:2');
    expect(usableToken('has a space')).toBeUndefined();
    expect(usableToken('x'.repeat(129))).toBeUndefined();
    expect(usableToken(42)).toBeUndefined();
  });
});
