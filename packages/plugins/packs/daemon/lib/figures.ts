/**
 * WHAT ONE PACK MEMBER SPENT AND HOW FULL ITS CONTEXT IS (the `spend` and `context` of a pack-table row).
 *
 * Tokens are MEASURED: the sum of the ferret's own turns, read through its harness (`FerretsApi.turnUsage`). The dollar
 * cost is Usage's priced figure and exists only once Usage has priced the session; before that the row says why, in a
 * sentence, and shows no zero. Nothing is estimated here, so nothing carries a `~`. Reads are short-lived memoised so a
 * panel that refreshes every half minute does not re-read sixty transcripts each time.
 */
import type { TurnUsage } from '@ferretry/core-ferrets/contract';
import type { PackContext, PackRow, PackSpend } from '../../contract/index.ts';

/** The four facts a row takes from the readers below. */
export interface PackFigures {
  readonly spend?: PackSpend;
  readonly spendWhy?: string;
  readonly context?: PackContext;
  readonly contextWhy?: string;
}

/** What the daemon can read about one ferret's context window (`FerretsApi.ingestEvidence`). */
export interface ContextEvidence {
  readonly contextTokens: number | null;
  readonly contextWindow: number | null;
  readonly contextEndPercent: number | null;
}

export interface FigureReaders {
  /** `undefined` is PARTIAL (harness off, reader failed), never zero. */
  turns(ferret: string): Promise<readonly TurnUsage[] | undefined>;
  /** Usage's priced cost of one session; `undefined` when it has none yet. Absent when Usage is off. */
  cost?: (ferret: string) => Promise<number | undefined>;
  evidence?: (ferret: string) => Promise<ContextEvidence | undefined>;
}

const sum = (turns: readonly TurnUsage[], pick: (turn: TurnUsage) => number | undefined): number =>
  turns.reduce((total, turn) => total + Math.max(0, pick(turn) ?? 0), 0);

/** Tokens summed over turns; `undefined` when a figure is not a whole count (a record this daemon does not understand). */
export function sumTurns(turns: readonly TurnUsage[]): Omit<PackSpend, 'costUsd' | 'costWhy'> | undefined {
  const spend = {
    inputTokens: sum(turns, turn => turn.inputTokens),
    outputTokens: sum(turns, turn => turn.outputTokens),
    cachedInputTokens: sum(turns, turn => turn.cacheReadTokens),
    turns: turns.length,
  };
  return Object.values(spend).every(Number.isSafeInteger) ? spend : undefined;
}

/** Why a cost is missing, in a sentence a reader can act on. */
export function costWhy(ended: boolean, usageOn: boolean): string {
  if (!usageOn) return 'Usage is off, so nothing here is priced.';
  return ended
    ? 'Usage has not priced this session yet; it reads the transcript a little after a ferret ends.'
    : 'Priced after the ferret ends; Usage prices a finished session, not a running one.';
}

/** Context fullness from the ferret's own state document; `now` while it lives, `last` once it ended. */
export function contextOf(
  evidence: ContextEvidence | undefined,
  ended: boolean,
): Pick<PackFigures, 'context' | 'contextWhy'> {
  if (evidence === undefined) return { contextWhy: 'Its state document could not be read.' };
  const { contextTokens: tokens, contextWindow: window, contextEndPercent: end } = evidence;
  const percent =
    tokens !== null && window !== null && window > 0 ? Math.min(100, (tokens / window) * 100) : (end ?? undefined);
  if (percent === undefined) return { contextWhy: 'Its harness has not reported a context size.' };
  return {
    context: {
      percent: Math.round(percent * 10) / 10,
      basis: ended ? 'last' : 'now',
      ...(tokens === null ? {} : { tokens }),
      ...(window === null ? {} : { window }),
    },
  };
}

/** One member's figures. Never throws: a reader that fails leaves a sentence, not a hole. */
export async function readFigures(readers: FigureReaders, ferret: string, ended: boolean): Promise<PackFigures> {
  const [turns, priced, evidence] = await Promise.all([
    readers.turns(ferret).catch(() => undefined),
    (readers.cost?.(ferret) ?? Promise.resolve(undefined)).catch(() => undefined),
    (readers.evidence?.(ferret) ?? Promise.resolve(undefined)).catch(() => undefined),
  ]);
  const context = contextOf(evidence, ended);
  if (turns === undefined)
    return { ...context, spendWhy: 'Its harness cannot be asked for usage (off, or the transcript is unreadable).' };
  const tokens = sumTurns(turns);
  if (tokens === undefined)
    return { ...context, spendWhy: 'Its usage records are not whole counts, so none is shown.' };
  return {
    ...context,
    spend: {
      ...tokens,
      ...(priced === undefined ? { costWhy: costWhy(ended, readers.cost !== undefined) } : { costUsd: priced }),
    },
  };
}

/** A memo that keeps one answer per ferret for `ttlMs`, so a refreshing panel costs one read per member per window. */
export function memoFigures(
  read: (ferret: string, ended: boolean) => Promise<PackFigures>,
  nowMs: () => number,
  ttlMs: number,
  maxEntries = 512,
): (ferret: string, ended: boolean) => Promise<PackFigures> {
  const kept = new Map<string, { readonly at: number; readonly ended: boolean; readonly figures: PackFigures }>();
  return async (ferret, ended) => {
    const now = nowMs();
    const hit = kept.get(ferret);
    // An ended ferret that Usage has priced does not change again; everything else is re-read after the window.
    const settled = hit?.ended === true && hit.figures.spend?.costUsd !== undefined;
    if (hit !== undefined && hit.ended === ended && (settled || now - hit.at < ttlMs)) return hit.figures;
    const figures = await read(ferret, ended);
    kept.delete(ferret);
    kept.set(ferret, { at: now, ended, figures });
    for (const oldest of kept.keys()) {
      if (kept.size <= maxEntries) break;
      kept.delete(oldest);
    }
    return figures;
  };
}

/** The sentence a member gets when it was not read at all because the table reads only so many. */
export const unreadWhy = (limit: number): Pick<PackRow, 'spendWhy' | 'contextWhy'> => ({
  spendWhy: `Not read: a pack table measures the first ${limit} ferrets only, to stay quick.`,
  contextWhy: `Not read: a pack table measures the first ${limit} ferrets only, to stay quick.`,
});
