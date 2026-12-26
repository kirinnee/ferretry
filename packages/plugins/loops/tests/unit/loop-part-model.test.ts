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
  partial: false,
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
    expect(minutesText(seat({ from: 0, to: null }), 5 * MIN)).toBe('5 min');
    expect(minutesText(seat({ from: 0, to: 20_000 }), 0)).toBe('under 1 min');
    expect(minutesText(seat({ from: 0, to: null, waiting: 'a free place' }), 5 * MIN)).toBe('waiting');
  });
});

describe('the model of the Loop part', () => {
  const view = (seats: LoopSeatRead[][], now: number) => loopPartModel(read(seats), now);

  it('makes a row per seat, reviewers numbered, and a total that says "at least" and why when a part is unknown', () => {
    const model = view(
      [[seat(), seat({ ferret: 'f-r', role: 'reviewer', area: 'area 1', usdMicros: null, tokens: null })]],
      20 * MIN,
    );
    expect(model.groups).toHaveLength(1);
    expect(model.groups[0]?.rows.map(row => row.role)).toEqual(['Builder', 'Reviewer 1 · area 1']);
    expect(model.groups[0]?.rows[1]).toMatchObject({ tokens: NOT_KNOWN, money: NOT_KNOWN });
    expect(model.totals).toEqual({
      time: '20 min',
      tokens: 'at least 12.3k in · 1.5k out',
      money: 'at least $1.25',
      context: '70k of 200k (35%)',
      why: 'The real figures may be higher: the usage of one reviewer is not known.',
    });
  });

  it('two reviewers of one area read apart', () => {
    const model = view(
      [
        [
          seat({ role: 'reviewer', area: 'area 1', ferret: 'f-1' }),
          seat({ role: 'reviewer', area: 'area 1', ferret: 'f-2' }),
        ],
      ],
      20 * MIN,
    );
    expect(model.groups[0]?.rows.map(row => row.role)).toEqual(['Reviewer 1 · area 1', 'Reviewer 2 · area 1']);
  });

  it('totals of a complete read carry no "at least" and no reason', () => {
    const model = view([[seat(), seat({ ferret: 'f-2', from: 10 * MIN, to: 25 * MIN })]], 30 * MIN);
    expect(model.totals).toMatchObject({ money: '$2.50', time: '25 min', why: null });
  });

  it('the total is the sum of the rows as shown: whole minutes and whole cents, added', () => {
    const minutes = view([[seat({ from: 0, to: 90_000 }), seat({ ferret: 'f-2', from: 0, to: 90_000 })]], 3 * MIN);
    expect(minutes.groups[0]?.rows.map(row => row.minutes)).toEqual(['2 min', '2 min']);
    expect(minutes.totals.time).toBe('4 min');
    const money = view([[seat({ usdMicros: 1_004_000 }), seat({ ferret: 'f-2', usdMicros: 1_004_000 })]], 20 * MIN);
    expect(money.groups[0]?.rows.map(row => row.money)).toEqual(['$1.00', '$1.00']);
    expect(money.totals.money).toBe('$2.00');
  });

  it('a ferret in the start line has used nothing: it is neither unknown nor counted', () => {
    const model = view(
      [
        [
          seat(),
          seat({
            ferret: 'f-w',
            role: 'reviewer',
            area: 'area 1',
            from: 10 * MIN,
            to: null,
            waiting: 'a free place',
            tokens: null,
            usdMicros: null,
            context: null,
          }),
        ],
      ],
      20 * MIN,
    );
    expect(model.groups[0]?.rows[1]).toMatchObject({ status: 'waits', minutes: 'waiting', tokens: '—', money: '—' });
    expect(model.totals).toMatchObject({ money: '$1.25', time: '10 min', why: null });
  });

  it('a ferret Usage has read only in part says "at least" in its row and in the total, and why', () => {
    const model = view([[seat({ partial: true })]], 20 * MIN);
    expect(model.groups[0]?.rows[0]).toMatchObject({ tokens: 'at least 12.3k in · 1.5k out', money: 'at least $1.25' });
    expect(model.totals).toMatchObject({
      money: 'at least $1.25',
      why: 'The real figures may be higher: the usage of one builder was read only in part.',
    });
  });

  it('says the status first: works, waits or done', () => {
    const model = view(
      [[seat(), seat({ ferret: 'f-2', to: null }), seat({ ferret: 'f-3', to: null, waiting: 'a free place' })]],
      20 * MIN,
    );
    expect(model.groups[0]?.rows.map(row => row.status)).toEqual(['done', 'works', 'waits']);
  });

  it('draws each ferret as a stretch of one shared time line', () => {
    const model = view(
      [[seat({ from: 0, to: 10 * MIN }), seat({ ferret: 'f-2', from: 10 * MIN, to: 40 * MIN })]],
      40 * MIN,
    );
    expect(model.groups[0]?.rows.map(row => [row.left, row.width])).toEqual([
      [0, 25],
      [25, 75],
    ]);
  });

  it('an empty read has no groups and no line on top', () => {
    const model = loopPartModel({ task: 'F1', run: null, rounds: [], notes: [] }, 0);
    expect(model.groups).toEqual([]);
    expect(model.headline).toBe('');
  });
});

describe('the line on top and the order of the rounds', () => {
  const three = (last: LoopSeatRead[], over: Partial<LoopRead> = {}): LoopRead => ({
    ...read([[seat()], [seat({ ferret: 'f-2' })], last]),
    ...over,
  });

  it('names the round and who works or waits, and shows the newest round first and open', () => {
    const model = loopPartModel(
      three([
        seat({ ferret: 'f-3', from: 0, to: 5 * MIN }),
        seat({ ferret: 'f-4', role: 'reviewer', area: 'area 1', to: null }),
        seat({ ferret: 'f-5', role: 'reviewer', area: 'area 1', to: null, waiting: 'a free place' }),
      ]),
      20 * MIN,
    );
    expect(model.headline).toBe('Round 3 of 6: a reviewer works, 1 waits for a free place');
    expect(model.groups.map(group => [group.n, group.open])).toEqual([
      [3, true],
      [2, false],
      [1, false],
    ]);
  });

  it('counts several at work, and names the state of the round when nobody runs', () => {
    const working = loopPartModel(
      three([
        seat({ ferret: 'f-3', to: null }),
        seat({ ferret: 'f-4', role: 'reviewer', area: 'area 1', to: null }),
        seat({ ferret: 'f-5', role: 'reviewer', area: 'area 1', to: null }),
      ]),
      20 * MIN,
    );
    expect(working.headline).toBe('Round 3 of 6: the builder and 2 reviewers work');
    expect(loopPartModel(three([seat({ ferret: 'f-3' })]), 20 * MIN).headline).toBe('Round 3 of 6: under review');
  });

  it('an ended run says how it ended instead', () => {
    const run = { state: 'passed' as const, reason: null, of: 6 };
    expect(loopPartModel(three([seat({ ferret: 'f-3' })], { run }), 20 * MIN).headline).toBe('Round 3 of 6: passed');
  });
});
