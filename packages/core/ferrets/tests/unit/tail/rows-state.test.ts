import { describe, expect, test } from 'bun:test';
import {
  EMPTY_READER,
  decodeReader,
  encodeReader,
  nextIncident,
  opaque,
  savedSession,
} from '../../../tail/lib/rows-state.ts';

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
    expect(nextIncident(state, 99_000)).toBe(8);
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
    expect(nextIncident(decodeReader(text), 123_456)).toBe(123_456);
  });

  test('a recognised state goes up by one, whatever the clock says', () => {
    expect(nextIncident(decodeReader(encodeReader({ scan: {}, incident: 5 })), 123_456)).toBe(6);
    expect(nextIncident(decodeReader(undefined), 123_456)).toBe(1);
  });
});
