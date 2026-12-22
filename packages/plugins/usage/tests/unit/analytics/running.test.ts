import { describe, expect, it } from 'bun:test';
import type { AnalyticsRawSession, SessionSpend } from '../../../contract/index.ts';
import type { AnalyticsIngestCandidate } from '../../../daemon/lib/analytics/ingestion.ts';
import { type JoinRunningInput, joinRunning, type LiveFerret } from '../../../daemon/lib/analytics/running.ts';

const NOW = '2026-12-22T12:00:00.000Z';
const CREATED = '2026-12-22T10:00:00.000Z';

const indexRow = (id: string, extra: Partial<AnalyticsRawSession> = {}): AnalyticsRawSession => ({
  id,
  agent: 'login-a',
  model: 'claude-opus-5-5',
  contextWindow: null,
  harness: 'claude',
  mode: 'auto',
  status: 'completed',
  label: id,
  cwd: '/work',
  parent: null,
  day: '2026-12-22',
  week: '2026-12-21',
  createdAt: CREATED,
  pricingModel: 'claude-opus-5-5',
  equivalentApiCostUsdMicros: 5_000,
  tokens: 100,
  inputTokens: 10,
  outputTokens: 20,
  cachedInputTokens: 50,
  cacheWriteInputTokens: 20,
  cacheWrite5mInputTokens: null,
  cacheWrite1hInputTokens: null,
  reasoningTokens: null,
  turns: 2,
  durationMs: 1_000,
  activeDurationMs: 500,
  machine: null,
  timeToFirstOutputMs: null,
  contextEndPercent: null,
  stalled: false,
  failed: false,
  completed: true,
  ...extra,
});

const candidate = (id: string, extra: Partial<AnalyticsIngestCandidate> = {}): AnalyticsIngestCandidate => ({
  id,
  agent: 'login-a',
  harness: 'claude',
  mode: 'lead',
  label: id,
  cwd: '/work',
  parent: null,
  selectedModel: 'claude-opus-5-5',
  createdAt: CREATED,
  ...extra,
});

const running = (id: string, extra: Partial<AnalyticsIngestCandidate> = {}): LiveFerret => ({
  candidate: candidate(id, { finishedAt: null, status: 'running', ...extra }),
  running: true,
});
const ended = (id: string, extra: Partial<AnalyticsIngestCandidate> = {}): LiveFerret => ({
  candidate: candidate(id, { finishedAt: '2026-12-22T11:59:40.000Z', status: 'completed', ...extra }),
  running: false,
});

const read = (extra: Partial<Extract<SessionSpend, { status: 'read' }>> = {}): SessionSpend => ({
  status: 'read',
  turns: 3,
  calls: 7,
  inputTokens: 1_000,
  cachedInputTokens: 600,
  cacheWriteInputTokens: 100,
  outputTokens: 200,
  cost: { usdMicros: 40_000, unpricedCalls: 0 },
  ...extra,
});

const join = (input: Partial<JoinRunningInput>) =>
  joinRunning({ rows: [], ferrets: [], spend: new Map(), now: NOW, catalog: [], ...input });

const idsOf = (rows: readonly AnalyticsRawSession[]): string[] => rows.map(row => row.id).sort();

describe('a running ferret in an Insights answer', () => {
  it('has one row made from its cached figures, marked running and priced at today’s list', () => {
    const { rows, running: counts } = join({ ferrets: [running('r1')], spend: new Map([['r1', read()]]) });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'r1',
      state: 'running',
      status: 'running',
      tokens: 1_200,
      inputTokens: 300,
      outputTokens: 200,
      cachedInputTokens: 600,
      cacheWriteInputTokens: 100,
      cacheWrite5mInputTokens: null,
      reasoningTokens: null,
      equivalentApiCostUsdMicros: 40_000,
      equivalentApiCostCurrentUsdMicros: 40_000,
      turns: 3,
      durationMs: 2 * 3_600_000,
      activeDurationMs: null,
      completed: false,
      failed: false,
      stalled: false,
      model: 'claude-opus-5-5',
    });
    expect(counts).toEqual({ running: 1, counted: 1, partlyRead: 0, notCounted: 0, ending: 0 });
  });

  it('says the split of its input is unknown when the fold cannot make it, never a guess', () => {
    const noWrite = read();
    const { cacheWriteInputTokens: _write, ...withoutWrite } = noWrite as Extract<SessionSpend, { status: 'read' }>;
    const { rows } = join({ ferrets: [running('r1')], spend: new Map([['r1', withoutWrite as SessionSpend]]) });

    expect(rows[0]).toMatchObject({
      tokens: 1_200,
      inputTokens: null,
      cacheWriteInputTokens: null,
      cachedInputTokens: 600,
    });
  });

  it('has no cost, with the reason, when a call had no price', () => {
    const { rows } = join({
      ferrets: [running('r1')],
      spend: new Map([['r1', read({ cost: { usdMicros: 9, unpricedCalls: 2 } })]]),
    });

    expect(rows[0]).toMatchObject({
      equivalentApiCostUsdMicros: null,
      equivalentApiCostCurrentUsdMicros: null,
      costGap: 'unknown_pricing_model',
      tokens: 1_200,
    });
  });

  it('has a row with every figure unknown when it was read only so far (a floor is not a total)', () => {
    const { rows, running: counts } = join({
      ferrets: [running('r1')],
      spend: new Map([['r1', { ...read(), status: 'partial', note: 'Read 40%' } as SessionSpend]]),
    });

    expect(rows[0]).toMatchObject({
      id: 'r1',
      state: 'running',
      tokens: null,
      equivalentApiCostUsdMicros: null,
      turns: null,
      costGap: 'transcript_incomplete',
    });
    expect(counts).toEqual({ running: 1, counted: 0, partlyRead: 1, notCounted: 0, ending: 0 });
  });

  it.each([
    ['pending', { status: 'pending', note: 'queued' } as SessionSpend],
    ['unreadable', { status: 'unreadable', note: 'gone' } as SessionSpend],
    ['absent', undefined],
  ])('has no row but is counted as not counted when it is %s', (_name, spend) => {
    const { rows, running: counts } = join({
      ferrets: [running('r1')],
      spend: spend === undefined ? new Map() : new Map([['r1', spend]]),
    });

    expect(rows).toEqual([]);
    expect(counts).toEqual({ running: 1, counted: 0, partlyRead: 0, notCounted: 1, ending: 0 });
  });

  it('is not counted when its creation instant cannot be read', () => {
    const { rows, running: counts } = join({
      ferrets: [running('r1', { createdAt: 'not a time' })],
      spend: new Map([['r1', read()]]),
    });

    expect(rows).toEqual([]);
    expect(counts.notCounted).toBe(1);
  });
});

describe('one ferret is running or ended in an answer, never both and never neither', () => {
  it('drops the index row of a ferret running again after a revive', () => {
    const { rows } = join({
      rows: [indexRow('r1', { tokens: 999 })],
      ferrets: [running('r1')],
      spend: new Map([['r1', read()]]),
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'r1', state: 'running', tokens: 1_200 });
  });

  it('drops the index row of a revived ferret that is not read yet, and says so, rather than keep its old total', () => {
    const { rows, running: counts } = join({ rows: [indexRow('r1')], ferrets: [running('r1')] });

    expect(rows).toEqual([]);
    expect(counts.notCounted).toBe(1);
  });

  it('keeps the index row of an ended ferret, marked ended, whatever the cache holds', () => {
    const { rows, running: counts } = join({
      rows: [indexRow('e1')],
      ferrets: [ended('e1')],
      spend: new Map([['e1', read()]]),
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'e1', state: 'ended', tokens: 100, status: 'completed' });
    expect(counts).toEqual({ running: 0, counted: 0, partlyRead: 0, notCounted: 0, ending: 0 });
  });

  it('keeps one row, figures unknown, for a ferret that ended and is not in the index yet', () => {
    const { rows, running: counts } = join({
      ferrets: [ended('e1', { status: 'failed' })],
      spend: new Map([['e1', read()]]),
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'e1',
      state: 'ended',
      status: 'failed',
      failed: true,
      tokens: null,
      equivalentApiCostUsdMicros: null,
      costGap: 'transcript_incomplete',
      durationMs: 7_180_000,
    });
    expect(counts).toEqual({ running: 0, counted: 0, partlyRead: 0, notCounted: 0, ending: 1 });
  });

  it('leaves out an ended ferret the index would never take (no creation instant)', () => {
    const { rows, running: counts } = join({ ferrets: [ended('e1', { createdAt: null })] });

    expect(rows).toEqual([]);
    expect(counts.ending).toBe(0);
  });

  it('keeps the index row of a ferret the registry no longer lists (archived)', () => {
    const { rows } = join({ rows: [indexRow('old')], ferrets: [running('r1')], spend: new Map([['r1', read()]]) });

    expect(idsOf(rows)).toEqual(['old', 'r1']);
    expect(rows.find(row => row.id === 'old')?.state).toBe('ended');
  });

  it('has each ferret at most once and an ended one exactly once, in every order of the lists', () => {
    const ferretsOf = (): LiveFerret[] => [running('a'), running('b'), ended('c'), ended('d')];
    const rowsOf = (): AnalyticsRawSession[] => [indexRow('a'), indexRow('b'), indexRow('c'), indexRow('x')];
    const spend = new Map<string, SessionSpend>([['a', read()]]);
    const permutations = <T>(items: readonly T[]): T[][] =>
      items.length <= 1
        ? [[...items]]
        : items.flatMap((item, at) =>
            permutations([...items.slice(0, at), ...items.slice(at + 1)]).map(rest => [item, ...rest]),
          );

    const answers = new Set<string>();
    for (const ferrets of permutations(ferretsOf())) {
      for (const rows of permutations(rowsOf())) {
        const joined = join({ rows, ferrets, spend });
        const ids = idsOf(joined.rows);
        // a: running and read (its stale row replaced); b: running, unread (no row); c: ended and indexed; d: ended, not indexed
        // yet; x: archived.
        expect(ids).toEqual(['a', 'c', 'd', 'x']);
        expect(joined.rows.find(row => row.id === 'a')?.state).toBe('running');
        expect(joined.rows.find(row => row.id === 'c')?.tokens).toBe(100);
        expect(joined.rows.find(row => row.id === 'd')?.tokens).toBeNull();
        expect(joined.running).toEqual({ running: 2, counted: 1, partlyRead: 0, notCounted: 1, ending: 1 });
        answers.add(JSON.stringify([...joined.rows].sort((p, q) => (p.id < q.id ? -1 : 1))));
      }
    }
    // The order of the inputs never changes the answer.
    expect(answers.size).toBe(1);
  });

  it('moves a ferret from running to ended to indexed without ever being in two rows or none', () => {
    const spend = new Map<string, SessionSpend>([['f', read()]]);
    // 1. running, not indexed. 2. just ended, not indexed. 3. ended, indexed. 4. revived: running, indexed row still there.
    const moments = [
      { rows: [], ferrets: [running('f')] },
      { rows: [], ferrets: [ended('f')] },
      { rows: [indexRow('f')], ferrets: [ended('f')] },
      { rows: [indexRow('f')], ferrets: [running('f')] },
    ];
    for (const moment of moments) {
      const { rows } = join({ ...moment, spend });
      expect(rows.filter(row => row.id === 'f')).toHaveLength(1);
    }
  });

  it('does not touch the rows it was given', () => {
    const rows = [indexRow('e1')];
    const before = JSON.stringify(rows);
    join({ rows, ferrets: [ended('e1')] });

    expect(JSON.stringify(rows)).toBe(before);
  });
});
