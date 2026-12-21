import { describe, expect, test } from 'bun:test';
import {
  EMPTY_READER,
  decodeReader,
  encodeReader,
  fitReader,
  nextIncident,
  opaque,
  savedSession,
} from '../../../tail/lib/rows-state.ts';
import { SAVED_STATE_MAX } from '../../../daemon/lib/tail-rows/read.ts';

const NONE = { epoch: 0, incident: 0 };

describe('the rows tap’s saved state', () => {
  test('a state it wrote reads back as it was', () => {
    const state = {
      scan: { messages: [9000, 'm9'], parts: [9001, 'p1'] },
      incident: 3,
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
    ['another shape (an earlier round’s)', JSON.stringify({ v: 1, o: 'ses_a\n/some/long/path', i: 1 })],
    ['another version', JSON.stringify({ v: 2, i: 1 })],
    ['a field too long', JSON.stringify({ v: 1, s: 'x'.repeat(401) })],
    ['an unknown key', JSON.stringify({ v: 1, i: 1, x: 1 })],
    ['a marker that is not the hash of a target', JSON.stringify({ v: 1, i: 1, o: 'ses_a\n/db' })],
  ])('%s is unrecognised, so it is never read as an empty state', (_name, text) => {
    expect(decodeReader(text).unrecognised).toBe(true);
  });

  test('the marker is the sha256 of its target, whatever length the target is, and never the target', () => {
    const long = `ses_a\n/${'x/'.repeat(2_000)}opencode.db`;
    expect(opaque(long)).toMatch(/^[0-9a-f]{64}$/);
    expect(opaque(long)).not.toContain('opencode');
    const state = { scan: { messages: [1, 'm'] as (string | number)[] }, incident: 4, open: opaque(long) };
    const text = encodeReader(state);
    expect(text).not.toContain('opencode');
    expect(decodeReader(text)).toEqual(state);
    expect(opaque('a')).not.toBe(opaque('b'));
  });

  test('a session longer than the bound is saved as its hash, so the saved state is always one it can read back', () => {
    expect(savedSession('ses_a')).toBe('ses_a');
    const long = 's'.repeat(2_000);
    expect(savedSession(long)).toBe(opaque(long));
    const text = encodeReader({ scan: {}, incident: 0, session: savedSession(long) });
    expect(decodeReader(text).unrecognised).toBeUndefined();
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
    const text = encodeReader({ scan, incident: 4, session: 'ses_a' });
    const state = decodeReader(text);
    expect(state.unrecognised).toBeUndefined();
    expect(state.incident).toBe(4);
    expect(state.session).toBe('ses_a');
    expect(state.scan).toEqual({});
  });

  test('a good position is kept next to a refused one', () => {
    const state = decodeReader(encodeReader({ scan: { messages: [1, longKey], parts: [2, 'p2'] }, incident: 1 }));
    expect(state.unrecognised).toBeUndefined();
    expect(state.scan).toEqual({ parts: [2, 'p2'] });
  });
});

describe('an unrecognised string still says how many incidents it had (R4-1b)', () => {
  test('a safe integer in the raw JSON is carried, so the next incident goes up from it', () => {
    const state = decodeReader(JSON.stringify({ v: 1, i: 7, x: 1 }));
    expect(state.unrecognised).toBe(true);
    expect(nextIncident(state, NONE, 99_000)).toEqual({ epoch: 0, incident: 8 });
  });

  test.each([
    ['not json', 'not json'],
    ['no incident', JSON.stringify({ v: 2 })],
    ['a fractional one', JSON.stringify({ v: 1, i: 1.5, x: 1 })],
    ['a negative one', JSON.stringify({ v: 1, i: -3, x: 1 })],
    ['a string', JSON.stringify({ v: 1, i: '4', x: 1 })],
    ['an unsafe one', '{"v":1,"i":9007199254740993,"x":1}'],
    ['the largest safe one', JSON.stringify({ v: 1, i: Number.MAX_SAFE_INTEGER, x: 1 })],
  ])('%s: the clock is the number, so it only goes up', (_name, text) => {
    expect(nextIncident(decodeReader(text), NONE, 123_456)).toEqual({ epoch: 0, incident: 123_456 });
  });

  test('a recognised state goes up by one, whatever the clock says', () => {
    expect(nextIncident(decodeReader(encodeReader({ scan: {}, incident: 5 })), NONE, 123_456)).toEqual({
      epoch: 0,
      incident: 6,
    });
    expect(nextIncident(decodeReader(undefined), NONE, 123_456)).toEqual({ epoch: 0, incident: 1 });
  });
});

describe('the next incident is strictly above every one this tail used (round 5, blocker 2)', () => {
  const lostText = 'not json';
  test('a clock that REPEATS never repeats a number: the runtime’s high-water mark is the floor', () => {
    const first = nextIncident(decodeReader(lostText), NONE, 1_700_000_000_000);
    expect(first).toEqual({ epoch: 0, incident: 1_700_000_000_000 });
    const again = nextIncident(decodeReader(lostText), first, 1_700_000_000_000);
    expect(again).toEqual({ epoch: 0, incident: 1_700_000_000_001 });
  });

  test('a clock that goes BACK never goes back: the number is above the high-water mark, not the clock', () => {
    const high = { epoch: 0, incident: 1_700_000_000_005 };
    expect(nextIncident(decodeReader(lostText), high, 1_000)).toEqual({ epoch: 0, incident: 1_700_000_000_006 });
  });

  test('a string that lost its number still gets a number above the high-water mark', () => {
    expect(nextIncident(decodeReader(lostText), { epoch: 0, incident: 40 }, 5)).toEqual({ epoch: 0, incident: 41 });
  });

  test('a state ahead of the mark is not gone back on, and the mark ahead of the state wins', () => {
    const state = decodeReader(encodeReader({ scan: {}, incident: 9 }));
    expect(nextIncident(state, { epoch: 0, incident: 3 }, 0)).toEqual({ epoch: 0, incident: 10 });
    expect(nextIncident(state, { epoch: 0, incident: 30 }, 0)).toEqual({ epoch: 0, incident: 31 });
  });

  test('AT THE MAXIMUM the number does not saturate (a repeat) and is never one the decoder refuses: a NEW EPOCH, incident 1', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const next = nextIncident(decodeReader(lostText), { epoch: 0, incident: max }, 123);
    expect(next).toEqual({ epoch: 1, incident: 1 });
    const saved = decodeReader(encodeReader({ scan: {}, ...next }));
    expect(saved.unrecognised).toBeUndefined();
    expect(saved).toMatchObject({ epoch: 1, incident: 1 });
    // A clock that is itself past the bound does not leak out of it either.
    expect(nextIncident(decodeReader(lostText), NONE, 2 ** 60)).toEqual({ epoch: 0, incident: 1 });
    // The new epoch goes on from there, and a state still holding the old epoch's maximum never beats it.
    expect(nextIncident(saved, next, 0)).toEqual({ epoch: 1, incident: 2 });
    const old = decodeReader(encodeReader({ scan: {}, incident: max }));
    expect(nextIncident(old, next, 0)).toEqual({ epoch: 1, incident: 2 });
  });
});

/** Round 6, blocker 2: the SERIALIZED state is bounded, not only each key. */
describe('a pair of positions that each pass the per-key rules but weigh too much together', () => {
  // 400 characters each, every one JSON-escaped to six: the shape the review measured (4,833 characters).
  const heavy = '\u0001'.repeat(400);
  const state = {
    scan: { messages: [10, heavy] as (string | number)[], parts: [10, heavy, 0] as (string | number)[] },
    incident: 3,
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
    const text = encodeReader({
      ...fitted.state,
      open: opaque('t'),
      incident: Number.MAX_SAFE_INTEGER,
      epoch: Number.MAX_SAFE_INTEGER,
    });
    expect(text.length).toBeLessThanOrEqual(SAVED_STATE_MAX);
    const back = decodeReader(encodeReader(fitted.state));
    expect(back.unrecognised).toBeUndefined();
    // No table restarts: each one still has a position (the larger one is a time alone).
    expect(back.scan.messages).toBeDefined();
    expect(back.scan.parts).toBeDefined();
  });

  test('a state that already fits is left exactly as it is', () => {
    const small = { scan: { messages: [9000, 'm9'], parts: [9001, 'p1', 0] }, incident: 1, session: 'ses_a' };
    expect(fitReader(small)).toEqual({ state: small, shrunk: false });
  });
});

describe('a checkpoint with no high-water mark (round 6, blocker 3)', () => {
  test('an unmarked state starts a NEW EPOCH above the clock and above every epoch it could name, never a repeated incident', () => {
    const unmarked = { scan: {}, incident: 0, unrecognised: true as const, unmarked: true as const };
    expect(nextIncident(unmarked, NONE, 0)).toEqual({ epoch: 1, incident: 1 });
    expect(nextIncident(unmarked, NONE, 1_700_000_000_000)).toEqual({ epoch: 1_700_000_000_000, incident: 1 });
    expect(nextIncident(unmarked, { epoch: 4, incident: 9 }, 0)).toEqual({ epoch: 5, incident: 1 });
  });
});
