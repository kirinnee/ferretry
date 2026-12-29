import { describe, expect, test } from 'bun:test';
import { crossed, joinRanges, oneClock, overlapOf, stripOf, totalsOf } from '../../daemon/lib/clock.ts';
import { minus } from '../../daemon/lib/place.ts';

const whole = { from: 0, to: 100 };

describe('one clock', () => {
  test('two ferrets at the same time count once, work wins over a wait, and it all adds up', () => {
    const clock = oneClock(
      [
        { part: 'waiting-you', from: 10, to: 60 },
        { part: 'building', from: 20, to: 40 },
        { part: 'building', from: 30, to: 50 },
        { part: 'reviewing', from: 45, to: 55 },
      ],
      whole,
    );
    expect(clock).toEqual([
      { part: 'nobody', from: 0, to: 10 },
      { part: 'waiting-you', from: 10, to: 20 },
      { part: 'building', from: 20, to: 50 },
      { part: 'reviewing', from: 50, to: 55 },
      { part: 'waiting-you', from: 55, to: 60 },
      { part: 'nobody', from: 60, to: 100 },
    ]);
    expect(totalsOf(clock)).toEqual([
      { part: 'nobody', ms: 50 },
      { part: 'building', ms: 30 },
      { part: 'waiting-you', ms: 15 },
      { part: 'reviewing', ms: 5 },
    ]);
  });

  test('what lies outside is cut, and a wish of no length has no clock', () => {
    expect(oneClock([{ part: 'tests', from: -50, to: 500 }], whole)).toEqual([{ part: 'tests', from: 0, to: 100 }]);
    expect(oneClock([{ part: 'tests', from: 0, to: 5 }], { from: 3, to: 3 })).toEqual([]);
    expect(stripOf([], { from: 3, to: 3 })).toEqual([]);
  });

  test('a long story is drawn in few pieces, each named by what took most of it, and they touch from start to end', () => {
    const clock = Array.from({ length: 1_000 }, (_, index) => ({
      part: index % 2 === 0 ? ('building' as const) : ('waiting-you' as const),
      from: index < 500 ? index * 10 : 5_000 + (index - 500) * 10,
      to: index < 500 ? index * 10 + 10 : 5_000 + (index - 500) * 10 + 10,
    }));
    const strip = stripOf(clock, { from: 0, to: 10_000 }, 7);
    expect(strip.length).toBeLessThanOrEqual(7);
    expect(strip[0]?.from).toBe(0);
    expect(strip.at(-1)?.to).toBe(10_000);
    for (const [index, piece] of strip.slice(1).entries()) expect(piece.from).toBe((strip[index] as { to: number }).to);
    expect(stripOf([{ part: 'building', from: 5, to: 8 }], { from: 5, to: 8 })).toEqual([
      { part: 'building', from: 0, to: 3 },
    ]);
    // Fewer milliseconds than pieces: a piece of no length is not drawn.
    const thin = Array.from({ length: 4 }, (_, index) => ({ part: 'tests' as const, from: index, to: index + 1 }));
    expect(stripOf(thin, { from: 0, to: 4 }, 3)).toEqual([{ part: 'tests', from: 0, to: 4 }]);
    expect(
      stripOf([...thin, ...thin.map(piece => ({ ...piece, from: 4, to: 4 }))], { from: 0, to: 4 }, 6).at(-1)?.to,
    ).toBe(4);
  });

  test('ranges join, cross and are taken away', () => {
    expect(
      joinRanges([
        { from: 5, to: 9 },
        { from: 0, to: 3 },
        { from: 3, to: 4 },
        { from: 7, to: 7 },
      ]),
    ).toEqual([
      { from: 0, to: 4 },
      { from: 5, to: 9 },
    ]);
    expect(
      overlapOf(
        [
          { from: 0, to: 4 },
          { from: 6, to: 9 },
        ],
        [{ from: 2, to: 7 }],
      ),
    ).toEqual([
      { from: 2, to: 4 },
      { from: 6, to: 7 },
    ]);
    expect(crossed([{ from: 0, to: 4, x: 1 }], [{ from: 3, to: 9, y: 2 }])).toEqual([
      { from: 3, to: 4, a: { from: 0, to: 4, x: 1 }, b: { from: 3, to: 9, y: 2 } },
    ]);
    expect(
      minus(
        [{ from: 0, to: 10 }],
        [
          { from: 2, to: 3 },
          { from: 8, to: 20 },
        ],
      ),
    ).toEqual([
      { from: 0, to: 2 },
      { from: 3, to: 8 },
    ]);
    expect(minus([{ from: 0, to: 2 }], [{ from: 5, to: 6 }])).toEqual([{ from: 0, to: 2 }]);
  });
});
