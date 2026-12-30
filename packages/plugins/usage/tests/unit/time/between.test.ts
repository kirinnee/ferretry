import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import { emptyFold, type TurnDraft } from '../../../daemon/lib/context/fold-state.ts';
import {
  helpersUnder,
  spansBetween,
  TimeBetweenReader,
  type TimeBetweenDeps,
  turnsBetween,
} from '../../../daemon/lib/time/between.ts';
import { emptyTime } from '../../../daemon/lib/time/fold.ts';
import type { Span } from '../../../daemon/lib/time/spans.ts';

const id = (name: string): FerretId => name as FerretId;
const span = (kind: Span['kind'], from: number, to: number): Span => ({ kind, waiting: false, from, to });
const turn = (startAt: number, costMicros: number, extra: Partial<TurnDraft> = {}): TurnDraft =>
  ({
    startAt,
    calls: 1,
    inNew: 10,
    inCache: 100,
    out: 1,
    costMicros,
    unpricedCalls: 0,
    costWhy: undefined,
    ...extra,
  }) as TurnDraft;
const costs = (
  turns: readonly TurnDraft[],
  more: { readonly calls: number; readonly costMicros: number } | undefined = undefined,
) => {
  const fold = emptyFold();
  fold.firstAt = 0;
  fold.turns = [...turns];
  for (const each of turns)
    for (const key of ['calls', 'inNew', 'inCache', 'out', 'costMicros', 'unpricedCalls'] as const)
      fold.totals[key] += each[key];
  fold.totals.calls += more?.calls ?? 0;
  fold.totals.costMicros += more?.costMicros ?? 0;
  return fold as never;
};

describe('what a ferret did between two times', () => {
  test('spans are cut to the windows; one that crosses both is in both, and touching ones of a kind are one', () => {
    const spans = [span('model', 0, 10), span('model', 10, 20), span('build', 20, 60), span('you', 60, 90)];
    expect(
      spansBetween(spans, [
        { from: 5, to: 30 },
        { from: 40, to: 61 },
      ]),
    ).toEqual([
      { kind: 'model', from: 5, to: 20 },
      { kind: 'build', from: 20, to: 30 },
      { kind: 'build', from: 40, to: 60 },
      { kind: 'you', from: 60, to: 61 },
    ]);
  });

  test('a turn is where it began; the ones no longer kept one by one are one sum with its stretch', () => {
    const windows = [{ from: 50, to: 100 }];
    const read = turnsBetween(costs([turn(40, 5), turn(60, 7), turn(100, 9)], { calls: 3, costMicros: 30 }), windows);
    expect(read.turns).toEqual([{ at: 60, usdMicros: 7, inputTokens: 10, cachedInputTokens: 100, outputTokens: 1 }]);
    expect(read.older).toMatchObject({ usdMicros: 30, from: 0, to: 40 });
    expect(turnsBetween(costs([turn(60, 7)]), windows).older).toBeUndefined();
  });

  test('a price nobody knows is null, and a part of one is a floor with its reason', () => {
    const windows = [{ from: 0, to: 100 }];
    const [none, some] = turnsBetween(
      costs([
        turn(1, 0, { unpricedCalls: 1, costWhy: 'No price for it.' }),
        turn(2, 5, { calls: 2, unpricedCalls: 1 }),
      ]),
      windows,
    ).turns;
    expect(none).toMatchObject({ usdMicros: null, why: 'No price for it.' });
    expect(some?.usdMicros).toBe(5);
    expect(some?.why).toBeString();
  });
});

describe('the reader', () => {
  const make = (over: Partial<TimeBetweenDeps['analyzer']> = {}, state = 'stopped') => {
    let running = 0;
    let most = 0;
    const fold = { ...emptyTime(), startedAt: 0, clock: 50, cursor: 50, spans: [span('model', 0, 50)] };
    const reader = new TimeBetweenReader({
      nowMs: () => 80,
      get: async ferret => (ferret === 'gone' ? undefined : ferretSummary({ id: ferret, state })),
      analyzer: {
        gated: async work => await work(),
        advance: async () => {
          running += 1;
          most = Math.max(most, running);
          await Promise.resolve();
          running -= 1;
          return { fold, status: 'read', note: undefined } as never;
        },
        cost: async () => ({ fold: costs([turn(1, 5)]), status: 'read', note: undefined }),
        ...over,
      },
    });
    return { reader, most: () => most };
  };
  const windows = [{ from: 0, to: 60 }];

  test('answers in the order it was asked, a few at a time; a record that is gone is said', async () => {
    const { reader, most } = make();
    const names = [
      'm0000000-00000001',
      'gone',
      ...Array.from({ length: 8 }, (_, index) => `m0000000-1000000${String(index)}`),
    ];
    const answers = await reader.read(names.map(name => ({ ferret: id(name), windows })));
    expect(answers.map(({ ferret }) => ferret as string)).toEqual(names);
    expect(answers[0]).toMatchObject({
      status: 'read',
      spans: [{ kind: 'model', from: 0, to: 50 }],
      turns: [{ at: 1, usdMicros: 5 }],
    });
    expect(answers[0]?.costWhy).toBeUndefined();
    expect(answers[1]).toMatchObject({ status: 'unreadable', spans: [], turns: [] });
    expect(most()).toBeLessThanOrEqual(3);
  });

  test('a cost Context could not read, or read in part, says why', async () => {
    const one = async (cost: TimeBetweenDeps['analyzer']['cost']) =>
      (await make({ cost }, 'idle').reader.read([{ ferret: id('m0000000-00000001'), windows }]))[0];
    expect((await one(async () => undefined))?.costWhy).toBeString();
    expect(await one(async () => ({ fold: costs([]), status: 'unreadable', note: 'It is gone.' }))).toMatchObject({
      costWhy: 'It is gone.',
      turns: [],
    });
    expect((await one(async () => ({ fold: costs([]), status: 'partial', note: undefined })))?.costWhy).toBeString();
    expect((await one(async () => ({ fold: costs([]), status: 'partial', note: 'More to read.' })))?.costWhy).toBe(
      'More to read.',
    );
  });

  test('a note of the timeline comes along, and a very long one is folded before it is cut', async () => {
    const many = Array.from({ length: 5_000 }, (_, index) =>
      span(index % 2 === 0 ? 'model' : 'command', index, index + 1),
    );
    const { reader } = make({
      advance: async () =>
        ({
          fold: { ...emptyTime(), startedAt: 0, clock: 5_000, cursor: 5_000, spans: many },
          status: 'partial',
          note: 'More to read.',
        }) as never,
    });
    const [answer] = await reader.read([{ ferret: id('m0000000-00000001'), windows: [{ from: 0, to: 5_000 }] }]);
    expect(answer?.note).toBe('More to read.');
    expect(answer?.spans.length).toBeLessThanOrEqual(2_000);
    expect(answer?.spans.at(-1)?.to).toBe(5_000);
  });
});

test('every ferret under some that was started in the window: the archived ones too, nearest first, each once', () => {
  const at = (ms: number): string => new Date(ms).toISOString();
  const known = [
    { id: 'b', parent: 'a', createdAt: null },
    { id: 'b', parent: 'a', createdAt: at(50) },
    { id: 'early', parent: 'a', createdAt: at(1) },
    { id: 'c', parent: 'early', createdAt: at(60) },
    { id: 'late', parent: 'a', createdAt: at(100) },
    { id: 'unsaid', parent: 'b' },
    { id: 'a', parent: 'c' },
    { id: 'x', parent: null },
    { id: 'y' },
  ];
  const window = { from: 10, to: 100, limit: 10 };
  expect(helpersUnder([id('a')], known, window) as unknown).toEqual({
    helpers: [
      { ferret: 'b', parent: 'a' },
      { ferret: 'unsaid', parent: 'b' },
      { ferret: 'c', parent: 'early' },
    ],
    cut: false,
  });
  const some = helpersUnder([id('a')], known, { ...window, limit: 1 });
  expect(some.helpers).toHaveLength(1);
  expect(some.cut).toBe(true);
});
