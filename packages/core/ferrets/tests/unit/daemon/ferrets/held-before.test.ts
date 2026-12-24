import { describe, expect, test } from 'bun:test';
import type { FerretHistoryEvent } from '../../../../contract/index.ts';
import { journalSaysHeld } from '../../../../daemon/lib/ferrets/held-before.ts';

const MINE = 'made-up-ferret-1';
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map(digit => `${digit.repeat(8)}-1111-4111-8111-111111111111`) as [
  string,
  string,
  string,
  string,
];
const line = (sequence: number, type: string, data: FerretHistoryEvent['data'], sessionId = MINE) =>
  ({ schemaVersion: 1, sequence, sessionId, time: '2026-01-01T00:00:00.000Z', type, data }) as FerretHistoryEvent;
const followed = (sequence: number, data: FerretHistoryEvent['data'], sessionId = MINE) =>
  line(sequence, 'session.conversation_followed', data, sessionId);
const says = (records: readonly FerretHistoryEvent[], conversation: string, unreadable = 0) =>
  journalSaysHeld({ records: [...records], unreadable }, MINE, conversation);

describe('whether a ferret’s own journal says it was in a conversation', () => {
  const sound = [line(3, 'session.started', {}), followed(4, { from: A, to: B }), followed(9, { to: C })];

  test('a followed line says it of both ends, and one without `from` only of its `to`', () => {
    for (const held of [A, B, C]) expect(says(sound, held)).toBe(true);
    expect(says(sound, D)).toBe(false);
    expect(says([], A)).toBe(false);
    expect(journalSaysHeld(undefined, MINE, A)).toBe(false);
  });

  test('no other event says it: a refused conversation least of all', () => {
    expect(says([line(1, 'session.conversation_not_followed', { to: A, why: 'x' })], A)).toBe(false);
  });

  test('a followed line that is odd is a no for the whole journal, beside a sound one too', () => {
    const odd: readonly FerretHistoryEvent['data'][] = [
      null,
      'a',
      [A],
      {},
      { from: A },
      { from: 7, to: A },
      { from: 'not an id', to: A },
      { from: A, to: '' },
    ];
    for (const data of odd) {
      expect(says([followed(1, data)], A)).toBe(false);
      expect(says([...sound, followed(10, data)], A)).toBe(false);
    }
    expect(says([...sound, followed(10, { from: A, to: B, extra: 1 })], A)).toBe(false);
  });

  test('a line of another ferret is a no for the whole journal, wherever it stands and whatever it says', () => {
    expect(says([followed(1, { from: A, to: B }, 'made-up-ferret-2')], A)).toBe(false);
    expect(says([...sound, line(10, 'session.started', {}, 'made-up-ferret-2')], A)).toBe(false);
  });

  test('a line that cannot be read, or one out of order, is a no for the whole journal', () => {
    expect(says(sound, A, 1)).toBe(false);
    expect(says([...sound, line(9, 'session.idle', {})], A)).toBe(false);
    expect(says([...sound, line(2, 'session.idle', {})], A)).toBe(false);
  });
});
