import { describe, expect, test } from 'bun:test';
import { EMPTY_READER, decodeReader, encodeReader, opaque, savedSession } from '../../../tail/lib/rows-state.ts';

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
