import type { FerretId, FerretSummary, LaunchRecord } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import {
  type AddedItem,
  type AnalyticsPricingRate,
  CONTEXT_ESTIMATED_FIELDS,
  type ContextAnalysis,
  type ContextCompaction,
  type ContextScope,
  type ContextTool,
  type ContextTurn,
  type InputSourceRow,
} from '../../../contract/index.ts';
import { type Folded, fixedLoadOf, insightsOf, repeatsOf, subFerretsOf, SUB_FERRETS_SHOWN } from './advice.ts';
import { costOfFolds, emptyFold, estimatedTokens, serverOf, type TurnDraft, whyOf } from './fold.ts';
import { compareOf, type PackFigures } from './packs.ts';
import type { Budget, FoldReads, Read } from './reads.ts';

/** The limits of one answer: a transcript reaches hundreds of MB and a pack 300+ ferrets. Set here; a caller cannot widen one. */
export const CONTEXT_LIMITS = {
  /** Analyses that may run at once on this daemon; one more is told to wait. */
  analyses: 2,
  /** Ferrets of one pack read at once. */
  ferrets: 3,
  /** Bytes of transcript one answer reads, across the whole pack. */
  readBytes: 256 * 1024 * 1024,
  /** How long one answer reads before it answers with what it has, in ms. */
  elapsedMs: 20_000,
  /** The bytes one page of the Conversation read covers. */
  pageBytes: 1024 * 1024,
} as const;
const TURNS_SHOWN = 400;
const COSTLIEST_SHOWN = 25;
/** The curves a chart draws: the ferrets with the largest context, one chart colour each (the theme has six). */
const GROWTH_SERIES_SHOWN = 6;
const COMPACTIONS_SHOWN = 6;
const MISSES_SHOWN = 200;
const ITEMS_SHOWN = 4;

const instant = (ms: number): string => new Date(ms).toISOString();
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
  const messages: AddedItem[] =
    turn.messageBytes > 0
      ? [
          {
            kind: 'message',
            label: 'Messages',
            tokens: { tokens: estimatedTokens(turn.messageBytes), estimated: true },
          },
        ]
      : [];
  return [...turn.items, ...messages].sort((a, b) => b.tokens.tokens - a.tokens.tokens).slice(0, ITEMS_SHOWN);
}

function turnRow(ferret: FerretId, turn: TurnDraft): ContextTurn {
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
    hitPercent: percent(turn.inCache, turn.inCache + turn.inNew),
    costUsdMicros: priced > 0 ? turn.costMicros : null,
    ...(turn.unpricedCalls === 0
      ? {}
      : {
          costWhy: `${String(turn.unpricedCalls)} of ${String(turn.calls)} calls have no price: ${whyOf(turn) ?? 'unknown'}`,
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

const SOURCES = [
  ['fixed', 'fixed'],
  ['file-reads', 'fileReads'],
  ['tool-results', 'toolResults'],
  ['messages', 'messages'],
] as const;

function sourcesOf(folded: readonly Folded[]): InputSourceRow[] {
  const tokens = SOURCES.map(([, key]) => Math.round(folded.reduce((sum, { fold }) => sum + fold.sources[key], 0)));
  const shares = sharesOf(tokens);
  return SOURCES.flatMap(([source], index) =>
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
 * Everything the Context view shows, from the folds of the ferrets in the scope. Totals come from each fold's own totals (which
 * outlive the rows it keeps), so a pack of long transcripts adds up the same whether its old turns are still kept or not.
 */
function assemble(input: {
  readonly ferret: FerretId;
  readonly scope: ContextScope;
  readonly now: number;
  readonly folded: readonly Folded[];
  readonly partial: ContextAnalysis['partial'];
  readonly fixedLoad: ContextAnalysis['fixedLoad'];
  readonly resultBytes: ReadonlyMap<string, number>;
  readonly packs: readonly PackFigures[];
}): ContextAnalysis {
  const { folded } = input;
  const totals = { calls: 0, turns: 0, inCache: 0, inNew: 0, out: 0 };
  let firstAt: number | undefined;
  let lastAt: number | undefined;
  let peak: { tokens: number; window: number | null; ferret: FerretId; turn: number } | null = null;
  let window: number | null = null;
  const rows: ContextTurn[] = [];
  const compactions: ContextCompaction[] = [];
  const costly: ContextTurn[] = [];
  for (const { member, fold } of folded) {
    for (const turn of [...fold.costly, ...fold.turns]) if (turn.calls > 0) costly.push(turnRow(member.id, turn));
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += fold.totals[key];
    if (fold.firstAt !== undefined) firstAt = Math.min(firstAt ?? fold.firstAt, fold.firstAt);
    if (fold.lastAt !== undefined) lastAt = Math.max(lastAt ?? fold.lastAt, fold.lastAt);
    if (fold.peak !== null && (peak === null || fold.peak.tokens > peak.tokens))
      peak = { tokens: fold.peak.tokens, window: fold.peak.window, ferret: member.id, turn: fold.peak.turn };
    if (fold.window !== null) window = Math.max(window ?? 0, fold.window);
    for (const turn of fold.turns) if (turn.calls > 0) rows.push(turnRow(member.id, turn));
    for (const item of fold.compactions) compactions.push({ ferret: member.id, ...item, at: instant(item.at) });
  }
  rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.n - b.n);
  compactions.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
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
  const shownTurns = rows.slice(-TURNS_SHOWN);
  const cost = costOfFolds(folded.map(entry => entry.fold));
  const inPerTurn = totals.turns > 0 ? Math.round(billed / totals.turns) : null;
  const cacheHitPercent = percent(totals.inCache, billed);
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
      cacheHitPercent,
      inPerTurn,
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
    compactions: compactions.slice(-COMPACTIONS_SHOWN),
    compactionsTotal: compactions.length,
    turns: shownTurns,
    costliest: costly
      .sort((a, b) => (b.costUsdMicros ?? -1) - (a.costUsdMicros ?? -1) || Date.parse(a.at) - Date.parse(b.at))
      .slice(0, COSTLIEST_SHOWN),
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
      inPerTurn,
      cacheHitPercent,
      costPerTurnUsdMicros:
        totals.turns > 0 && cost.unpricedCalls === 0 ? Math.round(cost.usdMicros / totals.turns) : null,
    }),
    inputSources: sourcesOf(folded),
    estimatedFields: CONTEXT_ESTIMATED_FIELDS,
  };
}

/** The ferrets of a pack: the root, then everything under it, the newest first. A ferret of no list is the root alone. */
export function packOf(root: FerretSummary, all: readonly FerretSummary[]): readonly FerretSummary[] {
  const byParent = new Map<string, FerretSummary[]>();
  for (const ferret of all)
    if (ferret.parent !== undefined) byParent.set(ferret.parent, [...(byParent.get(ferret.parent) ?? []), ferret]);
  const members: FerretSummary[] = [];
  const seen = new Set<string>([root.id]);
  const queue: FerretSummary[] = [root];
  for (let head = queue.shift(); head !== undefined; head = queue.shift())
    for (const child of byParent.get(head.id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      queue.push(child);
      members.push(child);
    }
  return [root, ...members.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))];
}

export interface AnalyzerDeps {
  readonly reads: FoldReads;
  readonly get: (ferret: FerretId) => Promise<FerretSummary | undefined>;
  readonly list: () => Promise<readonly FerretSummary[]>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  /** What the ferret's last launch loaded; absent where Ferrets keeps none. */
  readonly launchRecord?: (ferret: FerretId) => Promise<LaunchRecord | undefined>;
  /** The bytes of what a finished helper handed back (`signal done`), or none. */
  readonly resultBytes: (ferret: FerretId) => Promise<number | undefined>;
  readonly packs?: (ferret: FerretId) => readonly PackFigures[];
  readonly nowMs: () => number;
}

const INCOMPLETE = 'Some requests have incomplete usage records. Figures are a floor for complete requests.';

/**
 * One answer for ONE caller: `mayRead` is that caller's reach and decides which ferrets are in it. Callers share only the
 * per-ferret work of folding a transcript (`FoldReads`); the answer is assembled from the folds the caller may read, so a caller
 * with less reach is never handed another's pack. More than {@link CONTEXT_LIMITS}.analyses at once are told to wait (429).
 */
export function contextAnalyzer(deps: AnalyzerDeps) {
  let running = 0;
  const { reads } = deps;

  async function analyzeOne(
    root: FerretId,
    scope: ContextScope,
    options: { readonly fresh: boolean; readonly mayRead: (ferret: string) => boolean },
  ): Promise<ContextAnalysis> {
    const summary = await deps.get(root);
    if (summary === undefined) {
      reads.forget(root);
      throw new ApiError(404, `no ferret ${root}`, 'not_found');
    }
    const members = (scope === 'self' ? [summary] : packOf(summary, await deps.list())).filter(member =>
      options.mayRead(member.id),
    );
    const catalog = await deps.rates();
    const budget: Budget = { bytes: CONTEXT_LIMITS.readBytes, deadline: deps.nowMs() + CONTEXT_LIMITS.elapsedMs };
    const results = new Array<Read>(members.length);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let at = next++; at < members.length; at = next++) {
        const member = members[at] as FerretSummary;
        try {
          results[at] = await reads.read(member.id, catalog, options.fresh, budget);
        } catch (error) {
          if (error instanceof ApiError && error.code === 'plugin_unavailable') throw error;
          reads.forget(member.id);
          results[at] = {
            fold: emptyFold(),
            status: 'unreadable',
            limited: false,
            note: 'Its transcript could not be read; its figures are omitted.',
          };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONTEXT_LIMITS.ferrets, members.length) }, worker));
    if (results.length > 0 && results.every(read => read.status === 'unreadable'))
      throw new ApiError(503, results[0]?.note ?? 'No transcript can supply usage figures.', 'context_unavailable');

    const folded = members.map((member, index) => {
      const read = results[index] as Read;
      return {
        fold: read.fold,
        member: {
          id: member.id,
          ...(member.parent === undefined || member.id === root ? {} : { parent: member.parent }),
          name: member.name,
          harness: member.harness,
          status: read.status,
          ...(read.note === undefined ? {} : { note: read.note }),
          turns: read.fold.totals.turns,
          calls: read.fold.totals.calls,
        },
      };
    });
    const limited = results.filter(read => read.limited).length;
    const uncertain = results.filter(read => read.status === 'unreadable').length;
    const stalled = results.filter(read => read.stalled && !read.limited).length;
    const incomplete = results.some(read => read.fold.incompleteUsage);
    const resultBytes = new Map<string, number>();
    for (const entry of folded.filter(item => item.member.parent !== undefined).slice(0, SUB_FERRETS_SHOWN)) {
      const bytes = await deps.resultBytes(entry.member.id).catch(() => undefined);
      if (bytes !== undefined) resultBytes.set(entry.member.id, bytes);
    }
    const launch = await deps.launchRecord?.(root).catch(() => undefined);
    const own = folded.find(entry => entry.member.id === root);
    const fixedLoad = fixedLoadOf({
      status: own?.member.status ?? 'unreadable',
      ferret: root,
      harness: summary.harness,
      fold: own?.fold,
      launch,
      why: deps.launchRecord === undefined ? 'Ferrets keeps no launch record on this daemon.' : 'No launch record',
    });
    const launchesWhy = results.map(read => read.fold.launchesWhy).find(why => why !== undefined);
    const of = String(members.length);
    const cut = `${limited > 0 ? ' A read limit also left some transcripts unfinished.' : ''}${stalled > 0 ? ' Some readers are paused at an incomplete or oversized record.' : ''}`;
    const why =
      launchesWhy ??
      (incomplete
        ? INCOMPLETE
        : uncertain > 0
          ? `${String(uncertain)} of ${of} ferrets have unknown usage figures; their financial figures are omitted. Other readable ferrets are counted.${cut}`
          : stalled > 0
            ? 'Reading is paused at an incomplete or oversized record. Figures cover only the validated prefixes; a later request retries after a minute.'
            : `A read limit was reached (${String(CONTEXT_LIMITS.readBytes / 1024 / 1024)} MB or ${String(CONTEXT_LIMITS.elapsedMs / 1000)} seconds), so ${String(limited)} of ${of} ferrets were not read to their end. What was read is kept: open Context again to read on.`);
    return assemble({
      ferret: root,
      scope,
      now: deps.nowMs(),
      folded,
      fixedLoad,
      resultBytes,
      packs: deps.packs?.(root) ?? [],
      partial:
        limited === 0 && uncertain === 0 && stalled === 0 && !incomplete && launchesWhy === undefined
          ? null
          : { why, readFerrets: results.filter(read => read.status === 'read').length, ofFerrets: members.length },
    });
  }

  return async (
    root: FerretId,
    scope: ContextScope,
    options: { readonly fresh: boolean; readonly mayRead: (ferret: string) => boolean },
  ): Promise<ContextAnalysis> => {
    if (running >= CONTEXT_LIMITS.analyses)
      throw new ApiError(
        429,
        `${String(CONTEXT_LIMITS.analyses)} context analyses are already running on this daemon; try again in a moment.`,
        'context_busy',
      );
    running += 1;
    try {
      return await analyzeOne(root, scope, options);
    } finally {
      running -= 1;
    }
  };
}
