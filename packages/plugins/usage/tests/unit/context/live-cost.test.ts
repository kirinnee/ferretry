import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { LiveCostSchema, type SessionSpend } from '../../../contract/index.ts';
import { emptyFold, type FerretFold } from '../../../daemon/lib/context/fold-state.ts';
import { buildLiveCost, LIVE_COST_LISTED, type LiveCostInput } from '../../../daemon/lib/context/live-cost.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { CATALOG, T0, usage } from '../../support/context-fixtures.ts';

const HOUR = 3_600;
const NOW = T0 + 10 * HOUR * 1_000;
const CALL = 6_000;
const id = (name: string): FerretId => name as FerretId;

const ferret = (name: string, extra: Partial<FerretSummary> = {}): FerretSummary =>
  ({ id: id(name), name: `${name}-name`, state: 'working', login: 'login-a', ...extra }) as unknown as FerretSummary;

/** A fold whose calls ran at the given seconds before NOW. */
const foldOf = (agoSeconds: readonly number[], model = 'sonnet-x', login = 'login-a'): FerretFold => {
  const fold = emptyFold();
  foldEvents(
    fold,
    agoSeconds.map((ago, index) => usage(10 * HOUR - ago, { messageId: `m${String(index)}`, model })),
    CATALOG,
    { first: login, moves: [] },
  );
  return fold;
};

const read = (fold: FerretFold, status: 'read' | 'partial' = 'read', note?: string): SessionSpend => ({
  status,
  ...(note === undefined ? {} : { note }),
  turns: fold.totals.turns,
  calls: fold.totals.calls,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  cost: { usdMicros: fold.totals.costMicros, unpricedCalls: fold.totals.unpricedCalls },
});

const input = (
  ferrets: readonly FerretSummary[],
  folds: Record<string, FerretFold>,
  extra: Partial<LiveCostInput> = {},
): LiveCostInput => ({
  ferrets,
  spend: new Map(Object.entries(folds).map(([key, fold]) => [key, read(fold)])),
  windowsOf: key => (folds[key] === undefined ? undefined : { windows: folds[key].windows }),
  nowMs: NOW,
  mayRead: () => true,
  ...extra,
});

describe('the rolling cost of live sessions', () => {
  const ferrets = [
    ferret('lead'),
    ferret('helper-1', { parent: id('lead'), login: 'login-b' }),
    ferret('grand', { parent: id('helper-1'), login: 'login-b' }),
    ferret('other'),
  ];
  const folds = {
    lead: foldOf([60]),
    'helper-1': foldOf([30 * 60, 5 * HOUR], 'sonnet-x', 'login-b'),
    grand: foldOf([20], 'opus-x', 'login-b'),
    other: foldOf([2 * HOUR]),
  };

  test('says it is an estimate, and the answer is the wire the schema accepts', () => {
    // Act
    const cost = buildLiveCost(input(ferrets, folds));

    // Assert
    expect(LiveCostSchema.parse(cost)).toEqual(cost);
    expect(cost.estimate).toBe(true);
    expect(cost.note).toContain('estimate');
  });

  test('sums each session, and a lead with all its helpers, grandchildren too', () => {
    // Act
    const cost = buildLiveCost(input(ferrets, folds));

    // Assert
    expect(cost.sessions.find(row => String(row.id) === 'helper-1')).toMatchObject({
      lead: 'lead',
      windows: { '1h': { usdMicros: CALL, calls: 1 }, '24h': { usdMicros: 2 * CALL, calls: 2 } },
    });
    expect(String(cost.sessions.find(row => String(row.id) === 'grand')?.lead)).toBe('lead');
    const pack = cost.leads.find(row => String(row.id) === 'lead');
    expect(pack?.sessions).toBe(3);
    expect(pack?.windows['1h'].calls).toBe(3);
    expect(pack?.windows['24h'].calls).toBe(4);
    expect(cost.windows['24h'].calls).toBe(5);
  });

  test('breaks the sum down by login and by model', () => {
    // Act
    const cost = buildLiveCost(input(ferrets, folds));

    // Assert
    expect(cost.logins.map(row => [row.id, row.sessions, row.windows['24h'].calls])).toEqual([
      ['login-b', 2, 3],
      ['login-a', 2, 2],
    ]);
    expect(cost.models.map(row => [row.id, row.windows['24h'].calls])).toEqual([
      ['opus-x', 1],
      ['sonnet-x', 4],
    ]);
  });

  test('keeps only what a caller may read, and only the subtree under a named ferret', () => {
    // Act
    const mine = buildLiveCost(input(ferrets, folds, { mayRead: key => key !== 'other' }));
    const under = buildLiveCost(input(ferrets, folds, { under: 'helper-1' }));

    // Assert
    expect(mine.sessions.map(row => String(row.id)).sort()).toEqual(['grand', 'helper-1', 'lead']);
    expect(under.sessions.map(row => String(row.id)).sort()).toEqual(['grand', 'helper-1']);
    expect(under.windows['24h'].calls).toBe(3);
  });

  test('names a session not read yet or unreadable, and leaves it out of the sums instead of counting it as free', () => {
    // Act
    const cost = buildLiveCost(
      input(ferrets, folds, {
        spend: new Map([
          ['lead', read(folds.lead)],
          ['helper-1', { status: 'pending', note: 'Not read yet: queued.' }],
          ['grand', { status: 'unreadable', note: 'No transcript.' }],
        ]),
      }),
    );

    // Assert
    expect(cost.sessions.find(row => String(row.id) === 'helper-1')).toMatchObject({
      status: 'pending',
      note: 'Not read yet: queued.',
    });
    expect(cost.windows['24h'].calls).toBe(1);
    expect(cost.coverage).toMatchObject({ sessions: 4, read: 1, pending: 2, unreadable: 1 });
    expect(cost.coverage.why).toContain('not in these totals');
  });

  test('a read that paused before its first counted call is partial: no calls, and the totals say so instead of a measured zero', () => {
    // Arrange: the transcript was read only up to a record that is too large, so the fold holds no counted call yet.
    const paused: SessionSpend = {
      status: 'partial',
      note: 'Reading paused: the next transcript record is incomplete or too large.',
      turns: 0,
      calls: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      cost: { usdMicros: 0, unpricedCalls: 0 },
    };

    // Act
    const cost = buildLiveCost(
      input(
        [ferret('lead')],
        {},
        { spend: new Map([['lead', paused]]), windowsOf: () => ({ windows: emptyFold().windows }) },
      ),
    );

    // Assert
    expect(LiveCostSchema.parse(cost)).toEqual(cost);
    expect(cost.coverage).toMatchObject({ sessions: 1, read: 1, partial: 1, pending: 0 });
    expect(cost.coverage.why).toContain('partly read');
    expect(cost.coverage.why).toContain('no figure');
    expect(cost.sessions[0]).toMatchObject({ status: 'partial', note: paused.note });
    expect(cost.windows['24h'].calls).toBe(0);
  });

  test('a read that holds priced calls so far counts them, and still says it is partial (a floor)', () => {
    // Arrange
    const fold = foldOf([60]);
    const partial = read(fold, 'partial', 'Read 40% of its transcript so far.');

    // Act
    const cost = buildLiveCost(input([ferret('lead')], { lead: fold }, { spend: new Map([['lead', partial]]) }));

    // Assert
    expect(cost.coverage).toMatchObject({ read: 1, partial: 1 });
    expect(cost.coverage.why).toContain('floor');
    expect(cost.windows['24h'].calls).toBe(1);
  });

  test('a whole read has no partial count and no partial sentence', () => {
    const cost = buildLiveCost(input([ferret('lead')], { lead: foldOf([60]) }));
    expect(cost.coverage.partial).toBe(0);
    expect(cost.coverage.why).toBeUndefined();
  });

  test('counts calls with no price apart', () => {
    // Act
    const cost = buildLiveCost(input([ferret('a')], { a: foldOf([60], 'mystery') }));

    // Assert
    expect(cost.windows['1h']).toEqual({ usdMicros: 0, calls: 1, unpricedCalls: 1 });
  });

  test('lists the busiest sessions and counts the rest as omitted, with every total still counting them', () => {
    // Arrange
    const many = Array.from({ length: LIVE_COST_LISTED + 3 }, (_, index) => ferret(`s${String(index)}`));
    const manyFolds = Object.fromEntries(many.map(f => [f.id as string, foldOf([60])]));

    // Act
    const cost = buildLiveCost(input(many, manyFolds));

    // Assert
    expect(cost.sessions).toHaveLength(LIVE_COST_LISTED);
    expect(cost.coverage.omitted).toBe(3);
    expect(cost.windows['1h'].calls).toBe(LIVE_COST_LISTED + 3);
  });

  test('does not loop on a lineage that names itself, and still gives every session a lead', () => {
    // Arrange: two ferrets that each name the other as parent.
    const loop = [ferret('a', { parent: id('b') }), ferret('b', { parent: id('a') })];

    // Act
    const cost = buildLiveCost(input(loop, { a: foldOf([60]), b: foldOf([60]) }));

    // Assert
    expect(cost.sessions).toHaveLength(2);
    expect(cost.sessions.every(row => String(row.lead) === 'a' || String(row.lead) === 'b')).toBe(true);
  });

  test('says a week of buckets was cut short', () => {
    // Act
    const cost = buildLiveCost(
      input(
        [ferret('a')],
        { a: foldOf([60]) },
        { windowsOf: () => ({ windows: foldOf([60]).windows, evictedThrough: NOW - 2 * 3_600_000 }) },
      ),
    );

    // Assert: dropped cells reach back into the last 7 days and the last 24 hours (the cells lost are two hours old, so the last hour is whole)
    expect(cost.sessions[0]?.floor).toEqual(['24h', '7d']);
    expect(cost.coverage.why).toContain('floor');
  });

  test('says nothing could be stated when no session has been read, and carries each run’s call count', () => {
    // Act
    const cold = buildLiveCost({ ...input([ferret('a'), ferret('b')], {}), spend: new Map() });
    const warm = buildLiveCost(input([ferret('a')], { a: foldOf([60, 120]) }));

    // Assert
    expect(cold.coverage).toMatchObject({ sessions: 2, read: 0, pending: 2, notAsked: 0 });
    expect(cold.coverage.why).toContain('Nothing could be stated yet');
    expect(warm.sessions[0]?.total).toEqual({ usdMicros: 2 * CALL, calls: 2, unpricedCalls: 0 });
  });

  test('counts the sessions in scope it was not allowed to ask for, apart from the ones it did not list', () => {
    // Act
    const many = Array.from({ length: 5 }, (_, index) => ferret(`s${String(index)}`));
    const cost = buildLiveCost({
      ...input(many, Object.fromEntries(many.map(f => [f.id as string, foldOf([60])]))),
      askLimit: 3,
    });

    // Assert
    expect(cost.sessions).toHaveLength(3);
    expect(cost.coverage).toMatchObject({ sessions: 3, notAsked: 2, omitted: 0 });
    expect(cost.coverage.why).toContain('2 more sessions in scope were not asked for');
  });
});
