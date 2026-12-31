import { describe, expect, it } from 'bun:test';
import { tweenFrames } from '../../../../app/hypermedia/durian-shims/chart-glide.ts';

const axis = { key: 'axis', y: 10 };
const before = [axis, { key: 'bar', y: 4 }, { key: 'gone', y: 1 }];
const after = [
  { key: 'axis', y: 10 },
  { key: 'bar', y: 8 },
  { key: 'new', y: 2 },
];
const shown = (t: number) => tweenFrames(before, after, t).map(({ key, o, side }) => [key, o, side]);

describe('a chart between two states', () => {
  it('keeps what is the same, and fades what changed out and in', () => {
    expect(shown(0.25)).toEqual([
      ['bar~out', 0.75, 'out'],
      ['gone~out', 0.75, 'out'],
      ['axis', 1, undefined],
      ['bar', 0.25, 'in'],
      ['new', 0.25, 'in'],
    ]);
  });

  it('ends as the new state alone, and draws one state as it is', () => {
    const whole = after.map(p => ({ p, o: 1, key: p.key }));
    expect(tweenFrames(before, after, 1)).toEqual(whole);
    expect(tweenFrames(after, after, 0)).toEqual(whole);
  });
});
