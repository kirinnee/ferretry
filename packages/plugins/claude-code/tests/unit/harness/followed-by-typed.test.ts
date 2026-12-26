import { describe, expect, test } from 'bun:test';
import { judgeFollowedByTyped } from '../../../daemon/lib/harness/followed-by-typed.ts';

/** The judgment of a new file by what Ferretry itself typed, over records alone (no disk). Synthetic records. */

const T0 = Date.parse('2026-12-24T10:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms).toISOString();
const user = (content: unknown, ms = 0, extra: Record<string, unknown> = {}) => ({
  type: 'user',
  timestamp: at(ms),
  message: { role: 'user', content },
  ...extra,
});
/** Typed after every held time the cases below use (the held conversation's last write is at most T0 + 3 s). */
const TYPED_AT = T0 + 10_000;
const typed = (text: string, atMs = TYPED_AT) => [{ text, atMs }];

describe('a new file is the ferret’s own when it holds a message Ferretry typed and the held conversation stopped before it began', () => {
  test('the exact text, as a string or as text blocks, proves it; surrounding spaces do not matter', () => {
    const base = { typed: typed('hello there'), heldModifiedMs: T0 - 5_000 };
    expect(judgeFollowedByTyped({ ...base, records: [user('hello there')] })).toEqual({ proved: true });
    expect(judgeFollowedByTyped({ ...base, records: [user('  hello there\n')] })).toEqual({ proved: true });
    expect(judgeFollowedByTyped({ ...base, records: [user([{ type: 'text', text: 'hello there' }])] })).toEqual({
      proved: true,
    });
  });

  test('nothing typed, another text, a part of the text, a tool result or a meta record proves nothing', () => {
    const held = T0 - 5_000;
    expect(judgeFollowedByTyped({ records: [user('hello there')], typed: [], heldModifiedMs: held })).toMatchObject({
      proved: false,
    });
    expect(
      judgeFollowedByTyped({ records: [user('something else')], typed: typed('hello there'), heldModifiedMs: held }),
    ).toMatchObject({ proved: false });
    expect(
      judgeFollowedByTyped({ records: [user('hello there, more')], typed: typed('hello there'), heldModifiedMs: held }),
    ).toMatchObject({ proved: false });
    expect(
      judgeFollowedByTyped({
        records: [user([{ type: 'tool_result', content: 'hello there' }])],
        typed: typed('hello there'),
        heldModifiedMs: held,
      }),
    ).toMatchObject({ proved: false });
    expect(
      judgeFollowedByTyped({
        records: [user('hello there', 0, { isMeta: true })],
        typed: typed('hello there'),
        heldModifiedMs: held,
      }),
    ).toMatchObject({ proved: false });
    expect(
      judgeFollowedByTyped({
        records: [{ type: 'assistant', timestamp: at(0), message: { role: 'assistant', content: 'hello there' } }],
        typed: typed('hello there'),
        heldModifiedMs: held,
      }),
    ).toMatchObject({ proved: false });
    expect(
      judgeFollowedByTyped({ records: [user(7 as never)], typed: typed('hello there'), heldModifiedMs: held }),
    ).toMatchObject({ proved: false });
  });

  test('a held conversation written after the new file began, or a time nobody can read, proves nothing', () => {
    expect(
      judgeFollowedByTyped({ records: [user('hello there')], typed: typed('hello there'), heldModifiedMs: T0 + 3_000 }),
    ).toMatchObject({ proved: false });
    // Two seconds of slack are allowed: a write that lands as the next conversation begins.
    expect(
      judgeFollowedByTyped({ records: [user('hello there')], typed: typed('hello there'), heldModifiedMs: T0 + 1_500 }),
    ).toEqual({ proved: true });
    expect(
      judgeFollowedByTyped({
        records: [{ type: 'user', message: { role: 'user', content: 'hello there' } }],
        typed: typed('hello there'),
        heldModifiedMs: T0,
      }),
    ).toMatchObject({ proved: false });
    expect(
      judgeFollowedByTyped({ records: [user('hello there')], typed: typed('hello there'), heldModifiedMs: Number.NaN }),
    ).toMatchObject({ proved: false });
  });

  test('a text typed BEFORE the held conversation was last written proves nothing: the held conversation took it', () => {
    const held = T0 - 5_000;
    // The inner `claude -p "fix the login page"` the ferret started itself: same words, but typed before the held file's last write.
    expect(
      judgeFollowedByTyped({
        records: [user('fix the login page')],
        typed: typed('fix the login page', held - 1),
        heldModifiedMs: held,
      }),
    ).toMatchObject({ proved: false });
    expect(
      judgeFollowedByTyped({
        records: [user('fix the login page')],
        typed: typed('fix the login page', held),
        heldModifiedMs: held,
      }),
    ).toMatchObject({ proved: false });
    expect(
      judgeFollowedByTyped({
        records: [user('fix the login page')],
        typed: typed('fix the login page', held + 1),
        heldModifiedMs: held,
      }),
    ).toEqual({ proved: true });
  });

  test('of several texts only one typed after the last write counts: "continue" typed before and by hand elsewhere is no proof', () => {
    const held = T0 - 5_000;
    const lately = [
      { text: 'continue', atMs: held - 60_000 },
      { text: 'a later message', atMs: held + 20_000 },
    ];
    expect(judgeFollowedByTyped({ records: [user('continue')], typed: lately, heldModifiedMs: held })).toMatchObject({
      proved: false,
    });
    expect(judgeFollowedByTyped({ records: [user('a later message')], typed: lately, heldModifiedMs: held })).toEqual({
      proved: true,
    });
  });
});
