import { commandCostOf, commandFloorReasons } from './command-cost.ts';
import { costOfFolds } from './figures.ts';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import {
  type AddedItem,
  mergeCommandCosts,
  CONTEXT_ESTIMATED_FIELDS,
  type ContextAnalysis,
  type ContextCompaction,
  type ContextFixedLoad,
  type ContextMember,
  type ContextScope,
  type ContextTool,
  type ContextTurn,
  type InputSourceRow,
} from '../../../contract/index.ts';
import type { FoldSnapshot, TurnDraft } from './fold-state.ts';
import { compareOf, type PackFigures } from './median-pack.ts';
import { insightsOf } from './insights.ts';
import { repeatsOf } from './repeats.ts';
import { subFerretsOf } from './sub-ferrets.ts';
import { estimatedTokens, serverOf } from './tool-kind.ts';

/** The most turn rows one answer carries (the newest); `turnsTotal` counts them all. */
export const TURNS_SHOWN = 400;
/** The costliest turns one answer names, whatever turn they were. */
export const COSTLIEST_SHOWN = 25;
/** The curves a chart draws: the ferrets with the largest context, one chart colour each (the theme has six). */
export const GROWTH_SERIES_SHOWN = 6;
/** The newest compactions an answer marks and names (a chart with more is unreadable); `compactionsTotal` counts them all. */
export const COMPACTIONS_SHOWN = 6;
/** The cache misses one answer marks on the chart. */
const MISSES_SHOWN = 200;
/** The items a turn row names. */
const ITEMS_SHOWN = 4;

/** One ferret of the scope, with what its read made of it. */
export interface Folded {
  readonly member: ContextMember;
  readonly fold: FoldSnapshot;
}

const instant = (ms: number): string => new Date(ms).toISOString();
/** What `Date.parse(instant(ms))` gives, without the string: a Date keeps whole milliseconds. */
const wholeMs = (ms: number): number => Math.trunc(ms);

/** A turn waiting to be a row: the numbers its place in an order needs, and where to find it. Rows are made only for the ones shown. */
interface Candidate {
  readonly ferret: FerretId;
  readonly turn: TurnDraft;
  readonly at: number;
}
const candidate = (ferret: FerretId, turn: TurnDraft): Candidate => ({ ferret, turn, at: wholeMs(turn.startAt) });
/** The cost a turn row shows (`null`, sorted last, when nothing was priced). */
const shownCost = (turn: TurnDraft): number => (turn.calls - turn.unpricedCalls > 0 ? turn.costMicros : -1);
const round1 = (value: number): number => Math.round(value * 10) / 10;
const percent = (part: number, whole: number): number | null => (whole > 0 ? round1((part / whole) * 100) : null);

/** Whole percentages of `parts` that add to exactly 100 (largest remainders), or all zero for no total. */
function sharesOf(parts: readonly number[]): number[] {
  const total = parts.reduce((sum, part) => sum + part, 0);
  if (total <= 0) return parts.map(() => 0);
  const exact = parts.map(part => (part / total) * 100);
  const floors = exact.map(Math.floor);
  const order = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest);
  for (let left = 100 - floors.reduce((sum, part) => sum + part, 0), at = 0; left > 0; left -= 1, at += 1)
    floors[(order[at] as { index: number }).index] = (floors[(order[at] as { index: number }).index] as number) + 1;
  return floors;
}

function itemsOf(turn: TurnDraft): readonly AddedItem[] {
  const all =
    turn.messageBytes > 0
      ? [
          ...turn.items,
          {
            kind: 'message' as const,
            label: 'Messages',
            tokens: { tokens: estimatedTokens(turn.messageBytes), estimated: true as const },
          },
        ]
      : [...turn.items];
  return all.sort((a, b) => b.tokens.tokens - a.tokens.tokens).slice(0, ITEMS_SHOWN);
}

function turnRow(ferret: FerretId, turn: TurnDraft): ContextTurn {
  const billed = turn.inCache + turn.inNew;
  const priced = turn.calls - turn.unpricedCalls;
  return {
    ferret,
    n: turn.n,
    at: instant(turn.startAt),
    durationMs: Math.max(0, turn.endAt - turn.startAt),
    model: turn.lastModel ?? null,
    models: turn.models.length,
    calls: turn.calls,
    inCache: turn.inCache,
    inNew: turn.inNew,
    out: turn.out,
    hitPercent: percent(turn.inCache, billed),
    costUsdMicros: priced > 0 ? turn.costMicros : null,
    ...(turn.unpricedCalls === 0
      ? {}
      : {
          costWhy: `${String(turn.unpricedCalls)} of ${String(turn.calls)} calls have no price: ${turn.costWhy ?? 'unknown'}`,
        }),
    contextAfter: turn.ctxAfter,
    contextWindow: turn.window,
    added: turn.ctxAfter === null ? null : turn.ctxAfter - (turn.ctxBefore ?? 0),
    items: itemsOf(turn),
    miss:
      turn.miss === null
        ? null
        : { reason: turn.miss.reason, detail: turn.miss.detail, calls: turn.miss.calls, tokens: turn.miss.size },
    compacted: turn.compacted,
    toolCalls: turn.toolCalls,
  };
}

function toolsOf(folded: readonly Folded[]): ContextTool[] {
  const merged = new Map<string, { calls: number; errors: number; bytes: number }>();
  for (const { fold } of folded)
    for (const [tool, row] of Object.entries(fold.tools)) {
      const into = merged.get(tool) ?? { calls: 0, errors: 0, bytes: 0 };
      into.calls += row.calls;
      into.errors += row.errors;
      into.bytes += row.bytes;
      merged.set(tool, into);
    }
  const totalBytes = [...merged.values()].reduce((sum, row) => sum + row.bytes, 0);
  return [...merged]
    .map(([tool, row]) => ({
      tool,
      server: serverOf(tool),
      calls: row.calls,
      errors: row.errors,
      returned: { tokens: estimatedTokens(row.bytes), estimated: true as const },
      sharePercent: percent(row.bytes, totalBytes) ?? 0,
    }))
    .sort((a, b) => b.returned.tokens - a.returned.tokens || a.tool.localeCompare(b.tool));
}

const SOURCE_ORDER = ['fixed', 'file-reads', 'tool-results', 'messages'] as const;

function sourcesOf(folded: readonly Folded[]): InputSourceRow[] {
  const sum = { fixed: 0, 'file-reads': 0, 'tool-results': 0, messages: 0 };
  for (const { fold } of folded) {
    sum.fixed += fold.sources.fixed;
    sum['file-reads'] += fold.sources.fileReads;
    sum['tool-results'] += fold.sources.toolResults;
    sum.messages += fold.sources.messages;
  }
  const tokens = SOURCE_ORDER.map(source => Math.round(sum[source]));
  const shares = sharesOf(tokens);
  return SOURCE_ORDER.flatMap((source, index) =>
    (tokens[index] as number) > 0
      ? [
          {
            source,
            tokens: { tokens: tokens[index] as number, estimated: true as const },
            sharePercent: shares[index] as number,
          },
        ]
      : [],
  );
}

/**
 * Everything the Context view shows, from the folds of the ferrets in the scope. Pure: the folds are read, not changed.
 * Totals come from each fold's own totals (which outlive the rows it keeps), so a pack of long transcripts adds up the
 * same whether its old turns are still kept or not.
 */
export function assembleContext(input: {
  readonly ferret: FerretId;
  readonly scope: ContextScope;
  readonly now: number;
  readonly folded: readonly Folded[];
  readonly partial: ContextAnalysis['partial'];
  readonly fixedLoad: ContextFixedLoad;
  /** The bytes of what each helper's `signal done` wrote, by ferret; a helper with none is absent. */
  readonly resultBytes: ReadonlyMap<string, number>;
  /** The figures of the machine's last ended packs, for the comparison; none where the index cannot say. */
  readonly packs: readonly PackFigures[];
}): ContextAnalysis {
  const { folded } = input;
  const totals = { calls: 0, turns: 0, inCache: 0, inNew: 0, out: 0 };
  let firstAt: number | undefined;
  let lastAt: number | undefined;
  let peak: { tokens: number; window: number | null; ferret: FerretId; turn: number } | null = null;
  let window: number | null = null;
  const rows: Candidate[] = [];
  const compactions: {
    readonly ferret: FerretId;
    readonly at: number;
    readonly item: FoldSnapshot['compactions'][number];
  }[] = [];
  const costly: Candidate[] = [];
  for (const { member, fold } of folded) {
    for (const turn of [...fold.costly, ...fold.turns]) if (turn.calls > 0) costly.push(candidate(member.id, turn));
    totals.calls += fold.totals.calls;
    totals.turns += fold.totals.turns;
    totals.inCache += fold.totals.inCache;
    totals.inNew += fold.totals.inNew;
    totals.out += fold.totals.out;
    if (fold.firstAt !== undefined) firstAt = Math.min(firstAt ?? fold.firstAt, fold.firstAt);
    if (fold.lastAt !== undefined) lastAt = Math.max(lastAt ?? fold.lastAt, fold.lastAt);
    if (fold.peak !== null && (peak === null || fold.peak.tokens > peak.tokens))
      peak = { tokens: fold.peak.tokens, window: fold.peak.window, ferret: member.id, turn: fold.peak.turn };
    if (fold.window !== null) window = Math.max(window ?? 0, fold.window);
    for (const turn of fold.turns) if (turn.calls > 0) rows.push(candidate(member.id, turn));
    for (const item of fold.compactions) compactions.push({ ferret: member.id, at: wholeMs(item.at), item });
  }
  rows.sort((a, b) => a.at - b.at || a.turn.n - b.turn.n);
  compactions.sort((a, b) => a.at - b.at);
  // The curves worth drawing: the ferrets whose context grew largest, in the order of the pack (a tie keeps it).
  const curves = folded.flatMap(({ member, fold }) =>
    fold.growth.length === 0
      ? []
      : [{ ferret: member.id, points: fold.growth, peak: Math.max(...fold.growth.map(point => point[1])) }],
  );
  const drawn = [...curves].sort((a, b) => b.peak - a.peak).slice(0, GROWTH_SERIES_SHOWN);
  const drawnIds = new Set<string>(drawn.map(curve => curve.ferret));
  const billed = totals.inCache + totals.inNew;
  const members = folded.map(entry => entry.member);
  const repeated = repeatsOf(folded.map(({ member, fold }) => ({ id: member.id, fold })));
  const helpers = subFerretsOf(folded, input.resultBytes);
  const shownTurns = rows.slice(-TURNS_SHOWN).map(row => turnRow(row.ferret, row.turn));
  const cost = costOfFolds(folded.map(entry => entry.fold));
  return {
    v: 1,
    ferret: input.ferret,
    scope: input.scope,
    computedAt: instant(input.now),
    partial: input.partial,
    members,
    kpis: {
      ferrets: members.length,
      turns: totals.turns,
      calls: totals.calls,
      cost,
      tokensIn: billed,
      tokensInNew: totals.inNew,
      tokensOut: totals.out,
      cacheHitPercent: percent(totals.inCache, billed),
      inPerTurn: totals.turns > 0 ? Math.round(billed / totals.turns) : null,
      peak,
      wallMs: firstAt === undefined || lastAt === undefined ? null : lastAt - firstAt,
    },
    growth: {
      window,
      series: drawn.map(({ ferret, points }) => ({ ferret, points })),
      omittedSeries: curves.length - drawn.length,
      misses: folded
        .flatMap(({ member, fold }) =>
          drawnIds.has(member.id) ? fold.misses.map(miss => ({ ferret: member.id, ...miss })) : [],
        )
        .sort((a, b) => a.t - b.t)
        .slice(-MISSES_SHOWN),
    },
    compactions: compactions.slice(-COMPACTIONS_SHOWN).map(
      ({ ferret, item }): ContextCompaction => ({
        ferret,
        at: instant(item.at),
        turn: item.turn,
        trigger: item.trigger,
        before: item.before,
        after: item.after,
      }),
    ),
    compactionsTotal: compactions.length,
    turns: shownTurns,
    costliest: costly
      .sort((a, b) => shownCost(b.turn) - shownCost(a.turn) || a.at - b.at)
      .slice(0, COSTLIEST_SHOWN)
      .map(row => turnRow(row.ferret, row.turn)),
    turnsTotal: totals.turns,
    tools: toolsOf(folded),
    fixedLoad: input.fixedLoad,
    repeats: repeated.repeats,
    repeatsTotal: repeated.repeatsTotal,
    repeatsPartial: repeated.partial,
    unreferenced: repeated.unreferenced,
    subFerrets: helpers.rows,
    subFerretsTotal: helpers.total,
    insights: insightsOf({
      turns: shownTurns,
      turnsTotal: totals.turns,
      repeats: repeated,
      fixedLoad: input.fixedLoad,
    }),
    compare: compareOf(input.packs, {
      inPerTurn: totals.turns > 0 ? Math.round(billed / totals.turns) : null,
      cacheHitPercent: percent(totals.inCache, billed),
      costPerTurnUsdMicros:
        totals.turns > 0 && cost.unpricedCalls === 0 ? Math.round(cost.usdMicros / totals.turns) : null,
    }),
    inputSources: sourcesOf(folded),
    commands: mergeCommandCosts(
      folded.map(({ member, fold }) => {
        const cost = commandCostOf(fold);
        // A transcript not read to its end (still being read, cut by a limit) makes every figure of it a floor. Each sentence is
        // said once: the member's own note often holds the very words the fold's floor reasons do.
        if (member.status === 'read') return cost;
        const said = new Set([
          member.note ?? 'A transcript was not read to its end, so figures are a floor.',
          ...commandFloorReasons(fold),
        ]);
        return { ...cost, partial: { why: [...said].join(' ') } };
      }),
    ),
    estimatedFields: CONTEXT_ESTIMATED_FIELDS,
  };
}
