/** An invented pack's Context answer, shaped like the daemon's: three ferrets, a compaction, a model switch, a TTL gap. */
import { type FerretId, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { CONTEXT_ESTIMATED_FIELDS, type ContextAnalysis, ContextAnalysisSchema } from '../../../../contract/index.ts';

const START = Date.UTC(2026, 11, 20, 9, 0, 0);
const at = (minutes: number): string => new Date(START + minutes * 60_000).toISOString();
const est = (tokens: number) => ({ tokens, estimated: true as const });

/** Parsed through the contract's own schema (the scene bundle for a browser cannot import the testing barrel). */
const ferretId = (id: string): FerretId => FerretIdSchema.parse(id);

export const IDS = { mara: ferretId('f-mara'), tobi: ferretId('f-tobi'), ines: ferretId('f-ines') } as const;

const turn = (
  ferret: FerretId,
  n: number,
  minutes: number,
  patch: Partial<ContextAnalysis['turns'][number]> = {},
): ContextAnalysis['turns'][number] => ({
  ferret,
  n,
  at: at(minutes),
  durationMs: 41_000,
  model: 'claude-opus-4-5',
  models: 1,
  calls: 6,
  inCache: 310_000,
  inNew: 14_000,
  out: 4_200,
  hitPercent: 95,
  costUsdMicros: 710_000,
  contextAfter: 64_000,
  contextWindow: 200_000,
  added: 7_200,
  items: [
    { kind: 'file-read', label: 'Read handlers.ts', tokens: est(3_900) },
    { kind: 'tool-result', label: 'Bash bun test log', tokens: est(2_100) },
  ],
  miss: null,
  compacted: false,
  toolCalls: 11,
  ...patch,
});

/** `scope: 'pack'` with the three ferrets; pass `self` for one. */
export const contextAnalysis = (
  scope: 'pack' | 'self' = 'pack',
  patch: Partial<ContextAnalysis> = {},
): ContextAnalysis => {
  const built = ContextAnalysisSchema.parse({
    v: 1,
    ferret: IDS.mara,
    scope,
    computedAt: at(190),
    partial: null,
    members:
      scope === 'pack'
        ? [
            { id: IDS.mara, name: 'mara', harness: 'claude-code', status: 'read', turns: 3, calls: 18 },
            { id: IDS.tobi, name: 'tobi', harness: 'claude-code', status: 'read', turns: 2, calls: 12 },
            { id: IDS.ines, name: 'ines', harness: 'codex', status: 'read', turns: 1, calls: 4 },
          ]
        : [{ id: IDS.mara, name: 'mara', harness: 'claude-code', status: 'read', turns: 3, calls: 18 }],
    kpis: {
      ferrets: scope === 'pack' ? 3 : 1,
      turns: 6,
      calls: 34,
      cost: { usdMicros: 19_570_000, unpricedCalls: 0 },
      tokensIn: 20_300_000,
      tokensInNew: 1_750_000,
      tokensOut: 209_000,
      cacheHitPercent: 91.4,
      inPerTurn: 700_000,
      peak: { tokens: 168_000, window: 200_000, ferret: IDS.tobi, turn: 2 },
      wallMs: 11_400_000,
    },
    growth: {
      window: 200_000,
      series: [
        {
          ferret: IDS.mara,
          points: [
            [START, 31_000],
            [START + 8 * 60_000, 64_000],
            [START + 52 * 60_000, 113_000],
            [START + 100 * 60_000, 61_000],
          ],
        },
        {
          ferret: IDS.tobi,
          points: [
            [START + 12 * 60_000, 40_000],
            [START + 40 * 60_000, 101_000],
            [START + 61 * 60_000, 168_000],
          ],
        },
        { ferret: IDS.ines, points: [[START + 58 * 60_000, 58_000]] },
      ],
      omittedSeries: 0,
      misses: [{ ferret: IDS.ines, t: START + 58 * 60_000, tokens: 58_000 }],
    },
    compactions: [{ ferret: IDS.tobi, at: at(62), turn: 2, trigger: 'auto', before: 168_000, after: 61_000 }],
    compactionsTotal: 1,
    turns: [
      turn(IDS.mara, 1, 0, {
        hitPercent: 80,
        miss: {
          reason: 'first-call',
          detail: 'The first call of the ferret wrote the prefix to the cache.',
          calls: 1,
          tokens: 9_000,
        },
      }),
      turn(IDS.mara, 2, 8),
      turn(IDS.tobi, 1, 12, {
        model: 'claude-sonnet-4-5',
        costUsdMicros: 400_000,
        hitPercent: 78,
        miss: {
          reason: 'ttl-gap',
          tokens: 80_000,
          detail: 'Idle 6m 40s; the 5-minute cache expired and ~80k was written again.',
          calls: 1,
        },
      }),
      turn(IDS.ines, 1, 58, {
        model: 'gpt-5-codex',
        costUsdMicros: null,
        costWhy: 'No price is known for gpt-5-codex; its cost is not counted.',
        contextAfter: 58_000,
        contextWindow: null,
        added: null,
        items: [],
      }),
      turn(IDS.tobi, 2, 61, { contextAfter: 168_000, compacted: true, added: 67_000 }),
      turn(IDS.mara, 3, 100, { contextAfter: 61_000, added: -52_000 }),
    ],
    turnsTotal: 6,
    costliest: [],
    tools: [
      { tool: 'Read', server: null, calls: 58, errors: 0, returned: est(214_000), sharePercent: 52 },
      { tool: 'Bash', server: null, calls: 71, errors: 3, returned: est(186_000), sharePercent: 34 },
      { tool: 'mcp__mobbin__search', server: 'mobbin', calls: 9, errors: 0, returned: est(37_000), sharePercent: 7 },
    ],
    fixedLoad: {
      ferret: IDS.mara,
      record: { status: 'recorded', at: at(-1) },
      firstRequest: 31_000,
      rows: [
        {
          kind: 'instruction-file',
          name: 'CLAUDE.md',
          source: 'CLAUDE.md',
          size: est(7_400),
          use: 'not-tracked',
          calls: 0,
        },
        { kind: 'mcp', name: 'ferretry', size: est(900), use: 'used', calls: 41 },
        { kind: 'mcp', name: 'mobbin', size: est(300), use: 'never-used', calls: 0 },
        { kind: 'skill', name: 'cli-authoring', size: null, use: 'used', calls: 1 },
        { kind: 'brief', name: 'Assigned task', size: est(1_200), use: 'not-tracked', calls: 0 },
      ],
      recorded: est(9_800),
      unrecorded: est(21_200),
    },
    repeats: [
      {
        kind: 'file',
        label: 'Read handlers.ts',
        times: 6,
        ferrets: 3,
        extra: est(74_000),
        avoidable: est(14_800),
        turns: [
          { ferret: IDS.mara, turn: 3 },
          { ferret: IDS.tobi, turn: 1 },
        ],
      },
    ],
    repeatsTotal: 1,
    repeatsPartial: false,
    unreferenced: [{ ferret: IDS.tobi, turn: 2, label: 'Read build.log', tokens: est(31_200) }],
    subFerrets: [
      {
        ferret: IDS.tobi,
        name: 'tobi',
        parent: IDS.mara,
        brief: est(9_100),
        result: est(3_400),
        turns: 2,
        costUsdMicros: 1_160_000,
        peak: 168_000,
      },
      {
        ferret: IDS.ines,
        name: 'ines',
        parent: IDS.tobi,
        brief: null,
        result: null,
        turns: 1,
        costUsdMicros: null,
        peak: null,
      },
    ],
    subFerretsTotal: 2,
    insights: [
      {
        id: 'repeat-read',
        kind: 'repeat-read',
        title: '1 read was repeated in the same context',
        detail: 'Read handlers.ts ×6.',
        savings: { tokens: 14_800, estimated: true },
        evidence: [
          {
            ferret: IDS.mara,
            turn: 3,
            detail: 'Read handlers.ts read again; first read at turn 1 and still in the context.',
            tokens: { tokens: 12_400, estimated: true },
          },
          {
            // A turn older than any row the table keeps: the citation carries its own evidence.
            ferret: IDS.tobi,
            turn: 1,
            detail: 'Read handlers.ts read again; first read at turn 1 and still in the context.',
            tokens: { tokens: 2_400, estimated: true },
          },
        ],
        evidenceTotal: 5,
        rule: 'Read a file once per task and keep what you need from it.',
      },
      {
        id: 'cache-miss:ttl-gap',
        kind: 'cache-miss',
        title: 'Cache missed 1 time: a pause longer than the cache lives',
        detail: '80000 tokens of input were written to the cache again instead of read from it.',
        savings: { tokens: 80_000, estimated: false },
        evidence: [
          {
            ferret: IDS.tobi,
            turn: 1,
            detail: 'Idle for 12 minutes, longer than the cache lives.',
            tokens: { tokens: 80_000, estimated: false },
          },
        ],
        evidenceTotal: 1,
        rule: 'Keep a long task moving: avoid pausing more than 5 minutes between model requests.',
      },
      {
        id: 'unused-mcp',
        kind: 'unused-mcp',
        title: '1 MCP server loaded, never called',
        detail: 'mobbin: loaded at launch and not called once by this ferret.',
        savings: null,
        evidence: [],
        evidenceTotal: 0,
        rule: 'Do not load the mobbin MCP server(s) for work that does not call them.',
      },
    ],
    compare: {
      status: 'ok',
      packs: 12,
      metrics: [
        { key: 'inPerTurn', thisPack: 700_000, p25: 410_000, median: 520_000, p75: 640_000 },
        { key: 'cacheHitPercent', thisPack: 91.4, p25: 84, median: 88, p75: 92 },
        { key: 'costPerTurnUsdMicros', thisPack: 670_000, p25: 380_000, median: 480_000, p75: 590_000 },
      ],
    },
    inputSources: [
      { source: 'fixed', tokens: est(8_730_000), sharePercent: 43 },
      { source: 'tool-results', tokens: est(4_260_000), sharePercent: 21 },
      { source: 'file-reads', tokens: est(3_860_000), sharePercent: 19 },
      { source: 'messages', tokens: est(3_450_000), sharePercent: 17 },
    ],
    commands: { rows: [], inputUsdMicros: 0, otherInputUsdMicros: 0, partial: null },
    estimatedFields: CONTEXT_ESTIMATED_FIELDS,
    ...patch,
  });
  // The costliest turns, costliest first, unless the case names its own.
  return patch.costliest === undefined
    ? {
        ...built,
        costliest: [...built.turns].sort((x, y) => (y.costUsdMicros ?? -1) - (x.costUsdMicros ?? -1)).slice(0, 25),
      }
    : built;
};

/**
 * A pack of 340 ferrets (40 live, 300 ended): the answer the daemon gives is bounded, so only 6 curves, the newest 6 of 90
 * compactions and the newest 400 of 12 000 turns arrive, with every count of what was left out.
 */
export const bigPackAnalysis = (): ContextAnalysis => {
  const ids = Array.from({ length: 340 }, (_, n) => FerretIdSchema.parse(`f-big-${String(n)}`));
  const members = ids.map((id, n) => ({
    id,
    name: n === 0 ? 'lead' : `${n < 41 ? 'live' : 'old'}-${String(n)}`,
    harness: n % 3 === 0 ? 'codex' : 'claude-code',
    status: 'read' as const,
    turns: 35,
    calls: 210,
  }));
  const base = contextAnalysis('pack');
  const series = ids.slice(0, 6).map((ferret, n) => ({
    ferret,
    points: [
      [START, 20_000 + n * 3_000],
      [START + 40 * 60_000, 60_000 + n * 20_000],
      [START + 100 * 60_000, 90_000 + n * 15_000],
    ] as [number, number][],
  }));
  return contextAnalysis('pack', {
    ferret: ids[0] as FerretId,
    members,
    kpis: { ...base.kpis, ferrets: 340, turns: 12_000, calls: 71_400 },
    growth: { window: 200_000, series, omittedSeries: 334, misses: [] },
    compactions: Array.from({ length: 6 }, (_, n) => ({
      ferret: ids[n % 6] as FerretId,
      at: at(5 + n * 4),
      turn: 3 + n,
      trigger: 'auto' as const,
      before: 168_000,
      after: 61_000,
    })),
    compactionsTotal: 90,
    turns: Array.from({ length: 400 }, (_, n) => turn(ids[n % 40] as FerretId, 1 + Math.floor(n / 40), n)),
    turnsTotal: 12_000,
    // The dearest turns are old ones the newest 400 rows do not reach.
    costliest: Array.from({ length: 25 }, (_, n) =>
      turn(ids[41 + n] as FerretId, 7, 3 + n, { costUsdMicros: 9_000_000 - n * 100_000 }),
    ),
  });
};
