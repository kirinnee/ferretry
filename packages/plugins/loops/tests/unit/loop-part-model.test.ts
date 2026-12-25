import { describe, expect, it } from 'bun:test';
import type { LoopRead, LoopSeatRead } from '../../contract/index.ts';
import { contextText, loopPartModel, minutesText, moneyText, NOT_KNOWN, tokensText } from '../../app/lib/loop-part.ts';

const MIN = 60_000;
const seat = (over: Partial<LoopSeatRead> = {}): LoopSeatRead => ({
  role: 'builder',
  area: null,
  ferret: 'f-b',
  model: 'made-up-model',
  from: 0,
  to: 10 * MIN,
  waiting: null,
  tokens: { input: 12_300, cached: 9_000, output: 1_500 },
  usdMicros: 1_250_000,
  context: { tokens: 70_000, window: 200_000 },
  ...over,
});
const read = (seats: LoopSeatRead[][]): LoopRead => ({
  task: 'F1',
  run: { state: 'active', reason: null, of: 6 },
  rounds: seats.map((each, index) => ({ n: index + 1, state: 'reviewing', head: null, seats: each, decided: [] })),
  notes: [],
});

describe('the words of the Loop part', () => {
  it('says "not known" for what nobody knows and never 0', () => {
    expect(tokensText(null)).toBe(NOT_KNOWN);
    expect(moneyText(null)).toBe(NOT_KNOWN);
    expect(contextText(null)).toBe(NOT_KNOWN);
    expect(tokensText({ input: 0, cached: 0, output: 0 })).toBe('0 in · 0 out');
  });

  it('writes tokens, money and context short', () => {
    expect(tokensText({ input: 12_300, cached: 0, output: 1_500 })).toBe('12.3k in · 1.5k out');
    expect(moneyText(1_250_000)).toBe('$1.25');
    expect(moneyText(4_000)).toBe('under $0.01');
    expect(contextText({ tokens: 70_000, window: 200_000 })).toBe('70k of 200k (35%)');
    expect(contextText({ tokens: 70_000, window: null })).toBe('70k');
  });

  it('counts minutes of a seat that still runs up to now, and waiting is said, not counted', () => {
    expect(minutesText(seat({ from: 0, to: 90 * MIN }), 0)).toBe('90 min');
    expect(minutesText(seat({ from: 0, to: null }), 5 * MIN)).toBe('5 min so far');
    expect(minutesText(seat({ from: 0, to: 20_000 }), 0)).toBe('under 1 min');
    expect(minutesText(seat({ from: 0, to: null, waiting: 'a free place' }), 5 * MIN)).toBe('waiting');
  });
});

describe('the model of the Loop part', () => {
  it('makes a row per seat in a group per round, with totals that say "at least" when a part is unknown', () => {
    const model = loopPartModel(
      read([[seat(), seat({ ferret: 'f-r', role: 'reviewer', area: 'area 1', usdMicros: null, tokens: null })]]),
      20 * MIN,
    );
    expect(model.groups).toHaveLength(1);
    expect(model.groups[0]?.rows.map(row => row.role)).toEqual(['Builder', 'Reviewer · area 1']);
    expect(model.groups[0]?.rows[1]).toMatchObject({ tokens: NOT_KNOWN, money: NOT_KNOWN });
    expect(model.totals).toEqual({
      minutes: '20 min',
      tokens: 'at least 12.3k in · 1.5k out',
      money: 'at least $1.25',
      context: '70k of 200k (35%)',
    });
  });

  it('totals of a complete read carry no "at least"', () => {
    const model = loopPartModel(read([[seat(), seat({ ferret: 'f-2', from: 10 * MIN, to: 25 * MIN })]]), 30 * MIN);
    expect(model.totals.money).toBe('$2.50');
    expect(model.totals.minutes).toBe('25 min');
  });

  it('draws each ferret as a stretch of one shared time line', () => {
    const model = loopPartModel(read([[seat({ from: 0, to: 10 * MIN }), seat({ ferret: 'f-2', from: 10 * MIN, to: 40 * MIN })]]), 40 * MIN);
    expect(model.groups[0]?.rows.map(row => [row.left, row.width])).toEqual([
      [0, 25],
      [25, 75],
    ]);
  });

  it('an empty read has no groups and no totals to show', () => {
    expect(loopPartModel({ task: 'F1', run: null, rounds: [], notes: [] }, 0).groups).toEqual([]);
  });
});
