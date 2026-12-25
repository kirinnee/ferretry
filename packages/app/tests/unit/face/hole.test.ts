import { describe, expect, test } from 'bun:test';
import { FACE_LIMITS, type FacePart } from '../../../src/fy-render/bounds.ts';
import {
  CORNER_ROOM_PX,
  chooseChat,
  movesChat,
  roundedRect,
  samePlace,
  settle,
  tooSmall,
} from '../../../src/face/app/hole.ts';

/** Where our real chat goes over the face's hole, and what it does while a person types. */

const part = (over: Partial<FacePart> = {}): FacePart => ({
  name: 'chat',
  ferret: 3,
  x: 10,
  y: 20,
  w: 500,
  h: 400,
  ...over,
});
const keyOf = (id: number): string | undefined => (id >= 1 && id <= 5 ? `real-${id}` : undefined);

describe('chooseChat', () => {
  test('the first chat hole of a ferret we gave out', () => {
    expect(chooseChat([part()], undefined, keyOf)).toEqual({
      kind: 'hole',
      key: 'real-3',
      rect: { x: 10, y: 20, w: 500, h: 400 },
    });
  });

  test('a hole for a number we never gave out is no hole', () => {
    expect(chooseChat([part({ ferret: 77 })], undefined, keyOf)).toBeUndefined();
  });

  test('a feed hole is not a chat', () => {
    expect(chooseChat([part({ name: 'feed' })], undefined, keyOf)).toBeUndefined();
  });

  test('under 320 x 360 the chat opens over the whole face', () => {
    expect(chooseChat([part({ w: FACE_LIMITS.chatWidth - 1 })], undefined, keyOf)).toEqual({
      kind: 'whole',
      key: 'real-3',
    });
    expect(chooseChat([part({ h: FACE_LIMITS.chatHeight - 1 })], undefined, keyOf)).toEqual({
      kind: 'whole',
      key: 'real-3',
    });
    expect(chooseChat([part({ w: 320, h: 360 })], undefined, keyOf)?.kind).toBe('hole');
  });

  test('an open ferret with no hole at all (a game) opens over the whole face', () => {
    expect(chooseChat([], 'real-2', keyOf)).toEqual({ kind: 'whole', key: 'real-2' });
  });

  test('no hole and nothing open is no chat', () => {
    expect(chooseChat([], undefined, keyOf)).toBeUndefined();
  });

  test('a hole that is not a box is skipped', () => {
    expect(roundedRect(part({ w: 0 }))).toBeUndefined();
    expect(roundedRect(part({ x: Number.NaN }))).toBeUndefined();
    expect(roundedRect(part({ x: 10.4, w: 99.6 }))).toEqual({ x: 10, y: 20, w: 100, h: 400 });
    expect(chooseChat([part({ w: -5 }), part({ ferret: 4 })], undefined, keyOf)).toMatchObject({ key: 'real-4' });
  });

  test("tooSmall is the seam's own limit", () => {
    expect(tooSmall({ x: 0, y: 0, w: FACE_LIMITS.chatWidth, h: FACE_LIMITS.chatHeight })).toBe(false);
  });
});

describe('WHILE HE TYPES NOTHING MOVES', () => {
  const here = chooseChat([part()], undefined, keyOf);
  const moved = chooseChat([part({ x: 300, y: 5, w: 400 })], undefined, keyOf);
  const another = chooseChat([part({ ferret: 4 })], undefined, keyOf);

  test('typing: a moved hole, another ferret or a vanished hole change nothing', () => {
    expect(settle(here, moved, true)).toBe(here);
    expect(settle(here, another, true)).toBe(here);
    expect(settle(here, undefined, true)).toBe(here);
  });

  test('not typing: the new place is taken', () => {
    expect(settle(here, moved, false)).toBe(moved);
    expect(settle(here, another, false)).toBe(another);
    expect(settle(here, undefined, false)).toBeUndefined();
  });

  test('typing with no chat yet: the first place is taken', () => {
    expect(settle(undefined, here, true)).toBe(here);
  });
});

describe('750 ms: what counts as the chat appearing or moving', () => {
  const here = chooseChat([part()], undefined, keyOf);
  test('it appears', () => expect(movesChat(undefined, here)).toBe(true));
  test('it moves a few pixels', () =>
    expect(movesChat(here, chooseChat([part({ x: 14 })], undefined, keyOf))).toBe(true));
  test('it changes ferret', () =>
    expect(movesChat(here, chooseChat([part({ ferret: 4 })], undefined, keyOf))).toBe(true));
  test('it goes from a hole to the whole window', () =>
    expect(movesChat(here, chooseChat([part({ w: 100 })], undefined, keyOf))).toBe(true));
  test('it stays', () => expect(movesChat(here, chooseChat([part()], undefined, keyOf))).toBe(false));
  test('it goes away', () => expect(movesChat(here, undefined)).toBe(false));
  test('two wholes of one ferret are the same place', () => {
    expect(samePlace({ kind: 'whole', key: 'a' }, { kind: 'whole', key: 'a' })).toBe(true);
    expect(samePlace({ kind: 'whole', key: 'a' }, { kind: 'whole', key: 'b' })).toBe(false);
  });
});

describe('a hole stays wholly inside the window', () => {
  const window = { width: 1000, height: 700 };

  test('left, top, width and height are clamped', () => {
    const place = chooseChat([part({ x: -50, y: -200, w: 600, h: 800 })], undefined, keyOf, window);
    expect(place).toEqual({ kind: 'hole', key: 'real-3', rect: { x: 0, y: 0, w: 550, h: 600 } });
    const right = chooseChat([part({ x: 800, y: 500, w: 600, h: 600 })], undefined, keyOf, window);
    expect(right).toEqual({ kind: 'whole', key: 'real-3' });
  });

  test('a hole wholly outside, or left too small by the window, is drawn over the whole face', () => {
    expect(chooseChat([part({ x: 5000, y: 20 })], undefined, keyOf, window)).toEqual({ kind: 'whole', key: 'real-3' });
    expect(chooseChat([part({ x: 900, y: 20 })], undefined, keyOf, window)).toEqual({ kind: 'whole', key: 'real-3' });
  });

  test('a hole that is already inside is left as it is', () => {
    expect(chooseChat([part()], undefined, keyOf, window)).toEqual({
      kind: 'hole',
      key: 'real-3',
      rect: { x: 10, y: 20, w: 500, h: 400 },
    });
  });
});

describe('a hole that sways', () => {
  test('a move of two pixels or less is no move', () => {
    const one = chooseChat([part()], undefined, keyOf);
    const swayed = chooseChat([part({ x: 12, y: 18, w: 501, h: 399 })], undefined, keyOf);
    const moved = chooseChat([part({ x: 40 })], undefined, keyOf);
    expect(movesChat(one, swayed)).toBe(false);
    expect(movesChat(one, moved)).toBe(true);
  });
});

describe('room for the corner button', () => {
  test('no chat starts under the corner: the top is kept free', () => {
    const place = chooseChat([part({ x: 10, y: 20, w: 500, h: 600 })], undefined, keyOf, {
      width: 1000,
      height: 700,
      minTop: CORNER_ROOM_PX,
    });
    expect(place).toEqual({ kind: 'hole', key: 'real-3', rect: { x: 10, y: CORNER_ROOM_PX, w: 500, h: 560 } });
  });
});
