import { describe, expect, test } from 'bun:test';
import type { Live } from '../../daemon/runner.ts';
import { placeForDesk, placeNotBack } from '../../daemon/held-runs.ts';

/** A made-up agent in hand: only what `placeForDesk` reads. */
const live = (parts: {
  current?: { start: number; end: number };
  request?: boolean;
  readTo?: number;
  merging?: boolean;
}): Live =>
  ({
    view: { merging: parts.merging === true ? { started: 'm1' } : undefined },
    mergeFrom: undefined,
    keeper: {
      current: parts.current,
      currentRequest: parts.request === true,
      readTo: parts.readTo ?? 0,
    },
  }) as unknown as Live;

describe('the place a desk commit carries', () => {
  test('a question in hand and the commit is not its own: the end of the last line handled whole (before the question)', () => {
    expect(placeForDesk(live({ current: { start: 100, end: 160 }, request: true, readTo: 100 }), false)).toBe(100);
  });

  test('a question in hand, a text still merging: the place stays as it was', () => {
    expect(
      placeForDesk(live({ current: { start: 100, end: 160 }, request: true, readTo: 100, merging: true }), false),
    ).toBeUndefined();
  });

  test("another line in hand (text waiting at the end of its step): that line's own place, never the end of an earlier one", () => {
    expect(placeForDesk(live({ current: { start: 100, end: 160 }, readTo: 100 }), false)).toBe(160);
  });

  test('a commit made for the line itself goes with the place behind that line', () => {
    expect(placeForDesk(live({ current: { start: 100, end: 160 }, request: true, readTo: 100 }), true)).toBe(160);
  });

  test('no line in hand: the end of the last line once nothing is merging, else no place', () => {
    expect(placeForDesk(live({ readTo: 240 }), false)).toBe(240);
    expect(placeForDesk(live({ readTo: 240, merging: true }), false)).toBeUndefined();
  });

  test('no agent held: no place', () => {
    expect(placeForDesk({ view: {}, keeper: undefined } as unknown as Live, true)).toBeUndefined();
  });

  test('the place saved never goes back: a later one wins, an earlier one is dropped, none keeps the saved one', () => {
    expect(placeNotBack(160, 100)).toBe(160);
    expect(placeNotBack(100, 160)).toBe(160);
    expect(placeNotBack(160, undefined)).toBe(160);
  });
});
