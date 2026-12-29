import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import {
  type BetweenSpan,
  type BetweenSpend,
  type BetweenTurn,
  type BetweenWindow,
  type HelperRow,
  type HelpersRead,
  type HelpersWindow,
  TIME_BETWEEN_LIMIT,
  type TimeBetween,
  type TimeBetweenRequest,
} from '../../../contract/index.ts';
import { CONTEXT_LIMITS } from '../context/analyzer.ts';
import type { Budget } from '../context/fold-reads.ts';
import type { TurnDraft } from '../context/fold-state.ts';
import type { CostRead } from './assemble.ts';
import type { TimeAnalyzer } from './analyzer.ts';
import { finishedTime } from './fold.ts';
import { foldSpans, type Span } from './spans.ts';

/**
 * WHAT FERRETS DID BETWEEN TWO TIMES (`contract/time-between.ts`): Time's fold cut to windows, and Context's turns that began in them. One
 * budget for the whole answer and the one gate Time and Pack share, so a page that polls can never stack reads of the daemon.
 */
export interface TimeBetweenDeps {
  readonly analyzer: Pick<TimeAnalyzer, 'gated' | 'advance' | 'cost'>;
  readonly get: (ferret: FerretId) => Promise<FerretSummary | undefined>;
  readonly nowMs: () => number;
}

/** The most stretches one ferret is cut into: past it the shortest neighbours are joined, and never a wait with work. */
const MAX_STRETCHES = 2_000;

const GONE = 'Its record is gone, so what it did is not known.';
const COST_UNKNOWN = 'Context could not read this ferret, so its cost is not known.';
const COST_PART = 'The cost covers only part of the transcript.';

const inside = (windows: readonly BetweenWindow[], at: number): boolean =>
  windows.some(window => at >= window.from && at < window.to);

/** The stretches cut to the windows; neighbours of one kind that touch are one. Both lists are in order, so one walk is enough. */
export function spansBetween(spans: readonly Span[], windows: readonly BetweenWindow[]): readonly BetweenSpan[] {
  const out: BetweenSpan[] = [];
  let first = 0;
  for (const window of windows) {
    while (first < spans.length && (spans[first] as Span).to <= window.from) first += 1;
    for (let index = first; index < spans.length; index += 1) {
      const span = spans[index] as Span;
      if (span.from >= window.to) break;
      const from = Math.max(span.from, window.from);
      const to = Math.min(span.to, window.to);
      if (to <= from) continue;
      const last = out.at(-1);
      if (last !== undefined && last.kind === span.kind && last.to === from) out[out.length - 1] = { ...last, to };
      else out.push({ kind: span.kind, from, to });
    }
  }
  return out;
}

const spendOf = (row: {
  readonly calls: number;
  readonly inNew: number;
  readonly inCache: number;
  readonly out: number;
  readonly costMicros: number;
  readonly unpricedCalls: number;
  readonly costWhy: string | undefined;
}): BetweenSpend => ({
  usdMicros: row.calls > 0 && row.unpricedCalls >= row.calls ? null : row.costMicros,
  ...(row.unpricedCalls > 0 ? { why: row.costWhy ?? COST_PART } : {}),
  inputTokens: row.inNew,
  cachedInputTokens: row.inCache,
  outputTokens: row.out,
});

const SUMMED = ['calls', 'inNew', 'inCache', 'out', 'costMicros', 'unpricedCalls'] as const;

/** The turns that began in a window, and the older ones that are only a sum. */
export function turnsBetween(
  fold: CostRead['fold'],
  windows: readonly BetweenWindow[],
): Pick<TimeBetween, 'turns' | 'older'> {
  const turns: readonly TurnDraft[] = fold.turns;
  const picked = turns.flatMap((turn): BetweenTurn[] =>
    inside(windows, turn.startAt) ? [{ at: turn.startAt, ...spendOf(turn) }] : [],
  );
  const left = { ...fold.totals };
  for (const turn of turns) for (const key of SUMMED) left[key] -= turn[key];
  const from = fold.firstAt;
  const to = turns[0]?.startAt ?? fold.lastAt;
  return left.calls <= 0 || from === undefined || to === undefined
    ? { turns: picked }
    : { turns: picked, older: { ...spendOf(left), from, to: Math.max(from, to) } };
}

export class TimeBetweenReader {
  constructor(private readonly deps: TimeBetweenDeps) {}

  /** One answer per request, in their order; at most {@link TIME_BETWEEN_LIMIT} are read. */
  async read(requests: readonly TimeBetweenRequest[]): Promise<readonly TimeBetween[]> {
    return await this.deps.analyzer.gated(async () => {
      const budget: Budget = {
        bytes: CONTEXT_LIMITS.readBytes,
        deadline: this.deps.nowMs() + CONTEXT_LIMITS.elapsedMs,
      };
      const asked = requests.slice(0, TIME_BETWEEN_LIMIT);
      const answers: TimeBetween[] = [];
      let next = 0;
      const worker = async (): Promise<void> => {
        for (let at = next++; at < asked.length; at = next++)
          answers[at] = await this.#one(asked[at] as TimeBetweenRequest, budget);
      };
      await Promise.all(Array.from({ length: Math.min(CONTEXT_LIMITS.ferrets, asked.length) }, worker));
      return answers;
    });
  }

  async #one({ ferret, windows }: TimeBetweenRequest, budget: Budget): Promise<TimeBetween> {
    const summary = await this.deps.get(ferret);
    if (summary === undefined) return { ferret, status: 'unreadable', note: GONE, spans: [], turns: [], costWhy: GONE };
    const advanced = await this.deps.analyzer.advance(ferret, budget);
    const cost = await this.deps.analyzer.cost(ferret, budget);
    const live = summary.state !== 'stopped' && advanced.status === 'read';
    const fold = finishedTime(
      advanced.fold,
      live ? this.deps.nowMs() : undefined,
      summary.state === 'working' || summary.state === 'starting',
    );
    const priced = cost === undefined || cost.status === 'unreadable' ? undefined : cost;
    const costWhy =
      priced === undefined
        ? (cost?.note ?? COST_UNKNOWN)
        : priced.status === 'read'
          ? undefined
          : (priced.note ?? COST_PART);
    return {
      ferret,
      status: advanced.status,
      ...(advanced.note === undefined ? {} : { note: advanced.note }),
      spans: spansBetween(
        fold.spans.length > MAX_STRETCHES ? foldSpans(fold.spans, 0, MAX_STRETCHES, false, true) : fold.spans,
        windows,
      ),
      ...(priced === undefined ? { turns: [] } : turnsBetween(priced.fold, windows)),
      ...(costWhy === undefined ? {} : { costWhy }),
    };
  }
}

/** A ferret and who started it, as the live list and the index of ended ferrets both say it. */
interface KnownFerret {
  readonly id: string;
  readonly parent?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
}

/**
 * Every ferret under `roots` that was started in the window, whatever its depth, nearest first: from the live list AND the index of ended
 * ferrets, which keeps who started a ferret after the archive took it out of the list. One started outside the window is walked through and
 * not named; one nobody knows the start of is named. At most `limit`, and `cut` when there were more.
 */
export function helpersUnder(
  roots: readonly FerretId[],
  known: readonly KnownFerret[],
  { from, to, limit }: HelpersWindow,
): HelpersRead {
  const byParent = new Map<string, Map<string, KnownFerret>>();
  for (const ferret of known) {
    if (ferret.parent === null || ferret.parent === undefined) continue;
    const under = byParent.get(ferret.parent) ?? new Map<string, KnownFerret>();
    under.set(ferret.id, ferret);
    byParent.set(ferret.parent, under);
  }
  const seen = new Set<string>(roots);
  const queue: string[] = [...seen];
  const helpers: HelperRow[] = [];
  for (const parent of queue) {
    for (const [id, { createdAt }] of byParent.get(parent) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(id);
      const started = Date.parse(createdAt ?? '');
      if (started < from || started >= to) continue;
      if (helpers.length >= limit) return { helpers, cut: true };
      helpers.push({ ferret: id as FerretId, parent: parent as FerretId });
    }
  }
  return { helpers, cut: false };
}
