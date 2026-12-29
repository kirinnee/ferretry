/** Where a ferret's Requests stand between the messages of its chat: by when they were raised, each once, none lost, and no answer moves one. */
import { describe, expect, it } from 'bun:test';
import { MOST_PLACED_REQUESTS, placeRequests } from '../../../app/chat/chat-requests.ts';

const START = Date.parse('2026-12-28T10:00:00.000Z');
const minute = (n: number): number => START + n * 60_000;

const said = (id: string, at?: number) => ({ id, ...(at === undefined ? {} : { at: minute(at) }) });
const asked = (n: number, at: number, state: 'open' | 'ended' = 'ended', endedAt = at) => ({
  id: `A${String(n)}`,
  title: `Ask ${String(n)}`,
  at: new Date(minute(at)).toISOString(),
  state,
  ...(state === 'open' ? {} : { ended: { said: 'yes', at: new Date(minute(endedAt)).toISOString() } }),
});
type Said = ReturnType<typeof said>;
type Asked = ReturnType<typeof asked>;

const placed = (entries: readonly Said[], requests: readonly Asked[]): string[] =>
  placeRequests(entries, requests).map(row =>
    row.kind === 'entry' ? row.entry.id : row.kind === 'request' ? row.request.id : `+${String(row.count)}`,
  );

const TALK = [said('a', 1), said('b', 5), said('c', 9)];

describe('the Requests between the messages', () => {
  it('leaves the messages as they are when there is none, and hands each row on as it came', () => {
    expect(placeRequests(TALK, [])).toEqual(TALK.map(entry => ({ kind: 'entry', entry })));
    expect(placeRequests([], [])).toEqual([]);
    const request = asked(1, 6);
    const row = placeRequests(TALK, [request])[2];
    expect(row).toEqual({ kind: 'request', key: 'request:A1', request });
    expect(row?.kind === 'request' && row.request).toBe(request);
  });

  it('lays one before the first message, between two, right at a message’s time, and after the last', () => {
    expect(placed(TALK, [asked(1, 0)])).toEqual(['A1', 'a', 'b', 'c']);
    expect(placed(TALK, [asked(1, 6)])).toEqual(['a', 'b', 'A1', 'c']);
    expect(placed(TALK, [asked(1, 5)])).toEqual(['a', 'b', 'A1', 'c']);
    expect(placed(TALK, [asked(1, 20)])).toEqual(['a', 'b', 'c', 'A1']);
    expect(placed([], [asked(2, 3), asked(1, 1)])).toEqual(['A1', 'A2']);
  });

  it('keeps several in one place by their time, then by their number', () => {
    expect(placed(TALK, [asked(10, 6), asked(9, 6), asked(11, 6), asked(3, 7)])).toEqual([
      'a',
      'b',
      'A9',
      'A10',
      'A11',
      'A3',
      'c',
    ]);
  });

  it('never moves a message without a time, and does not measure by it', () => {
    const talk = [said('x'), said('a', 1), said('y'), said('b', 5), said('z')];
    expect(placed(talk, [asked(1, 0), asked(2, 2), asked(3, 8)])).toEqual(['A1', 'x', 'a', 'A2', 'y', 'b', 'A3', 'z']);
    expect(placed([said('x'), said('y')], [asked(1, 4)])).toEqual(['A1', 'x', 'y']);
  });

  it('goes by the last message that was there where the times are not in order', () => {
    expect(placed([said('a', 1), said('late', 9), said('b', 3), said('c', 12)], [asked(1, 4), asked(2, 2)])).toEqual([
      'a',
      'A2',
      'late',
      'b',
      'A1',
      'c',
    ]);
  });

  it('moves none in its place when one of them is answered: no other comes under the finger', () => {
    const both = [asked(1, 6, 'open'), asked(2, 7, 'open'), asked(3, 8)];
    const before = placed(TALK, both);
    expect(before).toEqual(['a', 'b', 'A1', 'A2', 'A3', 'c']);
    expect(placed(TALK, [asked(1, 6, 'open'), asked(2, 7, 'ended', 30), asked(3, 8)])).toEqual(before);
    expect(placed(TALK, [asked(1, 6, 'ended', 30), asked(2, 7, 'open'), asked(3, 8)])).toEqual(before);
  });

  it('leaves one that is over where it was raised, however late it was answered', () => {
    expect(placed(TALK, [asked(1, 2, 'open')])).toEqual(['a', 'A1', 'b', 'c']);
    expect(placed(TALK, [asked(1, 2, 'ended', 30)])).toEqual(['a', 'A1', 'b', 'c']);
  });

  it('gives the same places again, in any order of reading, and lays one that is read twice once', () => {
    const requests = [asked(1, 2), asked(2, 6, 'open'), asked(3, 20)];
    const first = placeRequests(TALK, requests);
    expect(placeRequests(TALK, requests)).toEqual(first);
    expect(placeRequests(TALK, [...requests].reverse())).toEqual(first);
    expect(placeRequests(TALK, [...requests, asked(1, 2)])).toEqual(first);
  });

  it('does not move one when the talk goes on', () => {
    const requests = [asked(1, 6), asked(2, 10, 'open')];
    const before = placed(TALK, requests);
    expect(before).toEqual(['a', 'b', 'A1', 'c', 'A2']);
    expect(placed([...TALK, said('d', 11), said('draft')], requests)).toEqual([...before, 'd', 'draft']);
  });

  it('lays the newest hundred and says above them how many older ones there are', () => {
    const many = Array.from({ length: MOST_PLACED_REQUESTS + 5 }, (_, n) => asked(n + 1, 6 + n / 1_000));
    const rows = placed(TALK, many);
    expect(rows.slice(0, 4)).toEqual(['a', 'b', '+5', 'A6']);
    expect(rows.slice(-2)).toEqual(['A105', 'c']);
    expect(rows).toHaveLength(TALK.length + 1 + MOST_PLACED_REQUESTS);
    expect(placed(TALK, many.slice(5))).not.toContain('+0');
  });

  it('never counts one that waits among the older ones', () => {
    const many = Array.from({ length: MOST_PLACED_REQUESTS + 5 }, (_, n) => asked(n + 1, 6 + n / 1_000));
    const rows = placed(TALK, [asked(900, 0, 'open'), ...many]);
    expect(rows.slice(0, 5)).toEqual(['+6', 'A900', 'a', 'b', 'A7']);
  });

  it('lays one with a time nobody can read at the end, and loses none', () => {
    expect(placed(TALK, [{ ...asked(1, 2), at: 'soon' }, asked(2, 2)])).toEqual(['a', 'A2', 'b', 'c', 'A1']);
  });
});
