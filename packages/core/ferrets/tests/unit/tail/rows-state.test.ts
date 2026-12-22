import { describe, expect, test } from 'bun:test';
import {
  EMPTY_READER,
  decodeReader,
  encodeReader,
  fitReader,
  opaque,
  savedSession,
} from '../../../tail/lib/rows-state.ts';
import { SAVED_STATE_MAX } from '../../../daemon/lib/tail-rows/read.ts';

describe('the rows tap’s saved state', () => {
  test('a state it wrote reads back as it was', () => {
    const state = {
      scan: { messages: [9000, 'm9'], parts: [9001, 'p1'] },
      open: opaque('ses_a\n/db'),
      db: '1:2#abcdef0123456789',
      session: 'ses_a',
    };
    expect(decodeReader(encodeReader(state))).toEqual(state);
  });

  test('no saved state at all is a first read: empty, and not unrecognised', () => {
    expect(decodeReader(undefined)).toEqual(EMPTY_READER);
    expect(decodeReader(undefined).unrecognised).toBeUndefined();
  });

  test.each([
    ['not json at all', 'not json'],
    [
      'another shape (an earlier round’s, with an incident number)',
      JSON.stringify({ v: 1, o: 'ses_a\n/some/long/path', i: 1 }),
    ],
    ['another version', JSON.stringify({ v: 2 })],
    ['a field too long', JSON.stringify({ v: 1, s: 'x'.repeat(401) })],
    ['an unknown key', JSON.stringify({ v: 1, x: 1 })],
    ['an incident number or epoch, which no state keeps any more', JSON.stringify({ v: 1, i: 1, e: 2 })],
    ['a marker that is not the hash of a target', JSON.stringify({ v: 1, o: 'ses_a\n/db' })],
  ])('%s is unrecognised, so it is never read as an empty state', (_name, text) => {
    expect(decodeReader(text).unrecognised).toBe(true);
  });

  test('the marker is the sha256 of its target, whatever length the target is, and never the target', () => {
    const long = `ses_a\n/${'x/'.repeat(2_000)}opencode.db`;
    expect(opaque(long)).toMatch(/^[0-9a-f]{64}$/);
    expect(opaque(long)).not.toContain('opencode');
    const state = { scan: { messages: [1, 'm'] as (string | number)[] }, open: opaque(long) };
    const text = encodeReader(state);
    expect(text).not.toContain('opencode');
    expect(decodeReader(text)).toEqual(state);
    expect(opaque('a')).not.toBe(opaque('b'));
  });

  test('a session longer than the bound is saved as its hash, so the saved state is always one it can read back', () => {
    expect(savedSession('ses_a')).toBe('ses_a');
    const long = 's'.repeat(2_000);
    expect(savedSession(long)).toBe(opaque(long));
    const text = encodeReader({ scan: {}, session: savedSession(long) });
    expect(decodeReader(text).unrecognised).toBeUndefined();
  });

  test('no incident number is in the saved string at all (the gap id is anchored on the log’s head)', () => {
    expect(encodeReader({ scan: {}, session: 'ses_a' })).toBe('{"v":1,"s":"ses_a"}');
  });
});

describe('what it writes is always what it reads back (R4-1a)', () => {
  const longKey = 'k'.repeat(401);
  test.each([
    ['a key string longer than the bound', { messages: [1, longKey] as (string | number)[] }],
    ['a NULL time', { messages: [null, 'm1'] as unknown as (string | number)[] }],
    ['a NULL key column', { parts: [5, null] as unknown as (string | number)[] }],
    ['a non-finite number', { parts: [Number.NaN, 'p'] as (string | number)[] }],
    ['an infinite number', { messages: [1, Number.POSITIVE_INFINITY] as (string | number)[] }],
    ['more than eight keys', { messages: [1, 2, 3, 4, 5, 6, 7, 8, 9] as (string | number)[] }],
    ['an empty key', { messages: [] as (string | number)[] }],
  ])('%s is left out, never saved as a state the decoder refuses', (_name, scan) => {
    const text = encodeReader({ scan, session: 'ses_a' });
    const state = decodeReader(text);
    expect(state.unrecognised).toBeUndefined();
    expect(state.session).toBe('ses_a');
    expect(state.scan).toEqual({});
  });

  test('a good position is kept next to a refused one', () => {
    const state = decodeReader(encodeReader({ scan: { messages: [1, longKey], parts: [2, 'p2'] } }));
    expect(state.unrecognised).toBeUndefined();
    expect(state.scan).toEqual({ parts: [2, 'p2'] });
  });
});

/** Round 6, blocker 2: the SERIALIZED state is bounded, not only each key. */
describe('a pair of positions that each pass the per-key rules but weigh too much together', () => {
  // 400 characters each, every one JSON-escaped to six: the shape the review measured (4,833 characters).
  const heavy = '\u0001'.repeat(400);
  const state = {
    scan: { messages: [10, heavy] as (string | number)[], parts: [10, heavy, 0] as (string | number)[] },
    db: '1:2#abcdef0123456789',
    session: 'ses_a',
  };

  test('the encoded form of the shape really is past the limit (the premise)', () => {
    expect(JSON.stringify({ v: 1, m: state.scan.messages, p: state.scan.parts }).length).toBeGreaterThan(
      SAVED_STATE_MAX,
    );
  });

  test('fitReader brings it under the limit with the room the next write needs, keeps a position every table can go on from, and says it shrank', () => {
    const fitted = fitReader(state);
    expect(fitted.shrunk).toBe(true);
    const text = encodeReader({ ...fitted.state, open: opaque('t') });
    expect(text.length).toBeLessThanOrEqual(SAVED_STATE_MAX);
    const back = decodeReader(encodeReader(fitted.state));
    expect(back.unrecognised).toBeUndefined();
    // No table restarts: each one still has a position (the larger one is a time alone).
    expect(back.scan.messages).toBeDefined();
    expect(back.scan.parts).toBeDefined();
  });

  test('a state that already fits is left exactly as it is', () => {
    const small = { scan: { messages: [9000, 'm9'], parts: [9001, 'p1', 0] }, session: 'ses_a' };
    expect(fitReader(small)).toEqual({ state: small, shrunk: false });
  });
});
