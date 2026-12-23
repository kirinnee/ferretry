import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { type ContextTurn, MEDIAN_PACKS, MEDIAN_PACKS_NEEDED } from '../../../contract/index.ts';
import { fixedLoadOf } from '../../../daemon/lib/context/fixed-load.ts';
import { insightsOf, MIN_MISS_SAVINGS, MIN_REPEAT_SAVINGS } from '../../../daemon/lib/context/insights.ts';
import {
  compareOf,
  endedPacks,
  type IndexedSession,
  type PackFigures,
} from '../../../daemon/lib/context/median-pack.ts';
import { indexedPacks } from '../../../daemon/lib/context/indexed-packs.ts';
import type { RepeatsAnswer } from '../../../daemon/lib/context/repeats.ts';
import { emptyFold } from '../../../daemon/lib/context/fold-state.ts';

const id = (name: string): FerretId => name as FerretId;
const turn = (n: number, missReason: NonNullable<ContextTurn['miss']>['reason'] | null, tokens = 0): ContextTurn =>
  ({
    ferret: id('lead'),
    n,
    miss: missReason === null ? null : { reason: missReason, detail: 'd', calls: 1, tokens },
  }) as unknown as ContextTurn;
const NO_REPEATS: RepeatsAnswer = {
  repeats: [],
  repeatsTotal: 0,
  avoidable: 0,
  partial: false,
  unreferenced: [],
  earned: [],
  earnedTotal: 0,
};
const fixed = (names: readonly [string, 'mcp' | 'skill'][], status: 'read' | 'partial' | 'unreadable' = 'read') => {
  const fold = emptyFold();
  fold.firstContext = 1_000;
  return fixedLoadOf({
    ferret: id('lead'),
    harness: 'claude-code',
    fold,
    status,
    launch: {
      at: instantFromEpochMs(0),
      entries: names.map(([name, kind]) => ({ kind, name, bytes: 100 })),
    },
    why: 'x',
  });
};

describe('insights', () => {
  test('ranks sized savings largest first, then the ones whose size is not known, each with its evidence and rule', () => {
    const answer = insightsOf({
      turns: [
        turn(1, 'ttl-gap', 60_000),
        turn(2, 'ttl-gap', 40_000),
        turn(3, 'model-switch', 11_000),
        turn(4, 'first-call', 90_000),
      ],
      turnsTotal: 4,
      repeats: {
        ...NO_REPEATS,
        avoidable: 25_000,
        repeatsTotal: 2,
        earned: [
          {
            ferret: id('lead'),
            turn: 2,
            detail: 'Read a.ts read again; first read at turn 1 and still in the context.',
            tokens: { tokens: 12_000, estimated: true },
          },
        ],
        earnedTotal: 17,
        repeats: [
          {
            kind: 'file',
            label: 'Read a.ts',
            times: 3,
            ferrets: 1,
            extra: { tokens: 30_000, estimated: true },
            avoidable: { tokens: 25_000, estimated: true },
            turns: [{ ferret: id('lead'), turn: 2 }],
          },
        ],
      },
      fixedLoad: fixed([
        ['idle-a', 'mcp'],
        ['idle-b', 'mcp'],
        ['idle-skill', 'skill'],
      ]),
    });
    expect(answer.map(insight => insight.id)).toEqual([
      'cache-miss:ttl-gap',
      'repeat-read',
      'cache-miss:model-switch',
      'unused-mcp',
      'unused-skill',
    ]);
    expect(answer[0]).toMatchObject({
      savings: { tokens: 100_000, estimated: false },
      evidenceTotal: 2,
      evidence: [
        { ferret: 'lead', turn: 1, detail: 'd', tokens: { tokens: 60_000, estimated: false } },
        { ferret: 'lead', turn: 2, detail: 'd', tokens: { tokens: 40_000, estimated: false } },
      ],
    });
    expect(answer[1]).toMatchObject({
      savings: { tokens: 25_000, estimated: true },
      evidence: [{ turn: 2, tokens: { tokens: 12_000, estimated: true } }],
      evidenceTotal: 17,
    });
    expect(answer[3]).toMatchObject({ savings: null, evidence: [] });
    expect(answer[3]?.detail).toContain('idle-a, idle-b');
    for (const insight of answer) expect(insight.rule.length).toBeGreaterThan(20);
  });

  test('a repeat insight cites the reads that earned it, not the rows with the most extra tokens', () => {
    const [one] = insightsOf({
      turns: [],
      turnsTotal: 0,
      repeats: {
        ...NO_REPEATS,
        avoidable: 5_000,
        repeatsTotal: 1,
        earnedTotal: 1,
        earned: [
          {
            ferret: id('lead'),
            turn: 44,
            detail: 'd',
            tokens: { tokens: 5_000, estimated: true },
          },
        ],
        repeats: [
          {
            kind: 'file',
            label: 'Read other.ts',
            times: 9,
            ferrets: 4,
            extra: { tokens: 90_000, estimated: true },
            avoidable: { tokens: 0, estimated: true },
            turns: [{ ferret: id('other'), turn: 3 }],
          },
        ],
      },
      fixedLoad: fixed([]),
    });
    expect(one?.evidence.map(item => `${item.ferret}#${String(item.turn)}`)).toEqual(['lead#44']);
  });

  test.each(['partial', 'unreadable'] as const)(
    'no unused-tool suggestion rests on a transcript that was read %s',
    status => {
      const answer = insightsOf({
        turns: [],
        turnsTotal: 0,
        repeats: NO_REPEATS,
        fixedLoad: fixed(
          [
            ['idle-a', 'mcp'],
            ['idle-skill', 'skill'],
          ],
          status,
        ),
      });
      expect(answer).toEqual([]);
    },
  );

  test('a first call, a compaction and small savings start nothing; a cut turn list says so', () => {
    expect(
      insightsOf({
        turns: [
          turn(1, 'first-call', 900_000),
          turn(2, 'compaction', 900_000),
          turn(3, 'ttl-gap', MIN_MISS_SAVINGS - 1),
        ],
        turnsTotal: 3,
        repeats: { ...NO_REPEATS, avoidable: MIN_REPEAT_SAVINGS - 1 },
        fixedLoad: fixed([['used', 'mcp']]).rows.length === 1 ? fixed([]) : fixed([]),
      }),
    ).toEqual([]);
    const cut = insightsOf({
      turns: [turn(1, 'ttl-gap', 50_000)],
      turnsTotal: 400,
      repeats: NO_REPEATS,
      fixedLoad: fixed([]),
    });
    expect(cut[0]?.detail).toContain('newest 1 of 400 turns');
  });

  test('a server named with a long list is cut', () => {
    const names = Array.from({ length: 9 }, (_, n) => [`s${String(n)}`, 'mcp'] as [string, 'mcp']);
    const [one] = insightsOf({ turns: [], turnsTotal: 0, repeats: NO_REPEATS, fixedLoad: fixed(names) });
    expect(one?.detail).toContain('and 3 more');
  });
});

const row = (
  name: string,
  parent: string | null,
  ended: number,
  extra: Partial<IndexedSession> = {},
): IndexedSession => ({
  id: name,
  parent,
  finishedAt: new Date(Date.UTC(2026, 11, 1, 0, ended)).toISOString(),
  inputTokens: 100,
  cachedInputTokens: 800,
  cacheWriteInputTokens: 100,
  turns: 10,
  costUsdMicros: 1_000_000,
  ...extra,
});

describe('the median of ended packs', () => {
  test('groups ferrets under the root that started none, newest first, per-turn figures, excluded pack left out', () => {
    const rows = [
      row('a', null, 1),
      row('a1', 'a', 2, {
        turns: 10,
        costUsdMicros: 3_000_000,
        inputTokens: 300,
        cachedInputTokens: 1_600,
        cacheWriteInputTokens: 100,
      }),
      row('b', null, 5),
      row('orphan', 'running-root', 9),
      row('mine', null, 8),
    ];
    const packs = endedPacks(rows, 'mine');
    expect(packs).toEqual([
      { inPerTurn: 100, cacheHitPercent: 80, costPerTurnUsdMicros: 100_000 },
      { inPerTurn: 150, cacheHitPercent: 80, costPerTurnUsdMicros: 200_000 },
    ]);
    expect(endedPacks(rows, undefined)).toHaveLength(3);
    expect(endedPacks(rows, 'a1')).toHaveLength(2);
  });

  test('a figure a member could not state is not stated for the pack, and the newest 30 packs are the sample', () => {
    const packs = endedPacks(
      [row('x', null, 1, { costUsdMicros: null }), row('x1', 'x', 2), row('y', null, 3, { turns: 0 })],
      undefined,
    );
    expect(packs[1]).toMatchObject({ inPerTurn: 100, costPerTurnUsdMicros: null });
    expect(packs[0]).toMatchObject({ inPerTurn: null, costPerTurnUsdMicros: null });
    const many = Array.from({ length: MEDIAN_PACKS + 5 }, (_, n) => row(`p${String(n)}`, null, n));
    expect(endedPacks(many, undefined)).toHaveLength(MEDIAN_PACKS);
  });

  test('a cycle in the index is no pack', () => {
    expect(endedPacks([row('c1', 'c2', 1), row('c2', 'c1', 2)], undefined)).toEqual([]);
  });

  test('under five packs there is no middle yet; with five it is the quartiles of each figure', () => {
    const pack = (n: number): PackFigures => ({
      inPerTurn: n * 100,
      cacheHitPercent: 90,
      costPerTurnUsdMicros: n === 1 ? null : n,
    });
    expect(compareOf([pack(1)], pack(2))).toEqual({ status: 'not-enough', packs: 1, needed: MEDIAN_PACKS_NEEDED });
    const ok = compareOf([1, 2, 3, 4, 5].map(pack), { inPerTurn: 700, cacheHitPercent: null, costPerTurnUsdMicros: 3 });
    expect(ok).toMatchObject({ status: 'ok', packs: 5 });
    if (ok.status !== 'ok') throw new Error('expected a comparison');
    expect(ok.metrics.find(metric => metric.key === 'inPerTurn')).toEqual({
      key: 'inPerTurn',
      thisPack: 700,
      p25: 200,
      median: 300,
      p75: 400,
    });
    // Only four packs state a cost: too few to say.
    expect(ok.metrics.map(metric => metric.key)).toEqual(['inPerTurn', 'cacheHitPercent']);
    const none = Array.from(
      { length: 5 },
      (): PackFigures => ({
        inPerTurn: null,
        cacheHitPercent: null,
        costPerTurnUsdMicros: null,
      }),
    );
    expect(compareOf(none, none[0] as PackFigures)).toMatchObject({ status: 'not-enough', packs: 5 });
  });

  test('the index is read again only when it changed', () => {
    let reads = 0;
    let sessions = 1;
    const store = {
      rows: () => {
        reads += 1;
        return [
          {
            finishedAt: row('a', null, 1).finishedAt,
            signature: 'r2:a',
            raw: {
              id: 'a',
              parent: null,
              inputTokens: 1,
              cachedInputTokens: 1,
              cacheWriteInputTokens: 1,
              turns: 1,
              equivalentApiCostUsdMicros: 1,
            },
          },
        ];
      },
      status: () => ({ sessions, lastIngestedAt: 't' }),
    } as never;
    const packs = indexedPacks(store);
    expect(packs('z')).toHaveLength(1);
    packs('z');
    expect(reads).toBe(1);
    sessions = 2;
    packs('z');
    expect(reads).toBe(2);
  });

  test('a row set aside (its ferret runs again) is not an ended ferret of the comparison', () => {
    const raw = (id: string) => ({
      id,
      parent: null,
      inputTokens: 1,
      cachedInputTokens: 1,
      cacheWriteInputTokens: 1,
      turns: 1,
      equivalentApiCostUsdMicros: 1,
    });
    const store = {
      rows: () => [
        { finishedAt: row('a', null, 1).finishedAt, signature: 'r2:a', raw: raw('a') },
        { finishedAt: row('b', null, 1).finishedAt, signature: 'aside:r2:b', raw: raw('b') },
      ],
      status: () => ({ sessions: 2, lastIngestedAt: 't' }),
    } as never;
    // Two stored rows, one of them set aside: one pack, not two.
    expect(indexedPacks(store)('z')).toHaveLength(1);
  });
});
