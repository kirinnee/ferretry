/**
 * WHAT ONE PACK MEMBER SPENT AND HOW FULL ITS CONTEXT IS (the `spend` and `context` of a pack-table row).
 *
 * SPEND IS USAGE'S, NEVER PACK'S OWN: Pack reads no transcript and sums no turn. Usage's `sessionSpend` answers every member at
 * once from the folds the Context view uses, so both views show the same number ({@link spendOf} only translates its answer). A
 * member Usage has not read yet, cannot read, or read only in part SAYS SO in a sentence, and is never a made-up zero.
 *
 * Context fullness is read from each ferret's own state document, for the members the table reads figures for, and kept for
 * a short while so a panel that refreshes does not re-read sixty documents each time.
 */
import type { SessionSpend } from '@ferretry/plugin-usage/contract';
import type { PackContext, PackRow } from '../../contract/index.ts';

/** The context facts a row takes from the reader below. */
export interface PackFigures {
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
  evidence?: (ferret: string) => Promise<ContextEvidence | undefined>;
}

const MICROS = 1_000_000;

/**
 * One row's spend from Usage's reading of its session. `reading` is `undefined` when Usage did not answer for it, and `whyNone`
 * says why (Usage off, a failed call, a session missing from the answer).
 *
 *  - `read`: the counts, and the cost as the priced calls' sum. When some calls had no price the cost is a FLOOR (`unpricedCalls`
 *    says how many, `costWhy` why); when none could be priced there is no cost, only the sentence.
 *  - `partial`: the same, with `partial` saying why it is read only so far (still being read, or cut by a limit).
 *  - `pending` / `unreadable`: no counts and no cost, only `spendWhy`.
 */
export function spendOf(reading: SessionSpend | undefined, whyNone: string): Pick<PackRow, 'spend' | 'spendWhy'> {
  if (reading === undefined) return { spendWhy: whyNone };
  if (reading.status === 'pending' || reading.status === 'unreadable') return { spendWhy: reading.note };
  const { cost } = reading;
  const priced = cost.usdMicros > 0 || cost.unpricedCalls === 0;
  return {
    spend: {
      inputTokens: reading.inputTokens,
      outputTokens: reading.outputTokens,
      cachedInputTokens: reading.cachedInputTokens,
      turns: reading.turns,
      ...(priced ? { costUsd: cost.usdMicros / MICROS } : {}),
      ...(cost.unpricedCalls > 0 ? { unpricedCalls: cost.unpricedCalls } : {}),
      ...(cost.unpricedCalls > 0 || !priced
        ? { costWhy: cost.why ?? `${cost.unpricedCalls} of its calls could not be priced.` }
        : {}),
      ...(reading.status === 'partial'
        ? { partial: reading.note ?? 'Usage has read only part of this session so far.' }
        : {}),
    },
  };
}

/** Context fullness from the ferret's own state document; `now` while it lives, `last` once it ended. */
export function contextOf(evidence: ContextEvidence | undefined, ended: boolean): PackFigures {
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

/** One member's context. Never throws: a reader that fails leaves a sentence, not a hole. */
export async function readFigures(readers: FigureReaders, ferret: string, ended: boolean): Promise<PackFigures> {
  const evidence = await (readers.evidence?.(ferret) ?? Promise.resolve(undefined)).catch(() => undefined);
  return contextOf(evidence, ended);
}

/**
 * A memo that keeps one answer per ferret for `ttlMs`, and shares a read already under way: two viewers asking at once, or a
 * refresh that overlaps the last, wait for the one read instead of starting another. A failed read is not kept.
 */
export function memoFigures(
  read: (ferret: string, ended: boolean) => Promise<PackFigures>,
  nowMs: () => number,
  ttlMs: number,
  maxEntries = 512,
): (ferret: string, ended: boolean) => Promise<PackFigures> {
  const kept = new Map<
    string,
    { readonly at: number; readonly ended: boolean; readonly figures: Promise<PackFigures> }
  >();
  return async (ferret, ended) => {
    const now = nowMs();
    const hit = kept.get(ferret);
    if (hit !== undefined && hit.ended === ended && now - hit.at < ttlMs) return await hit.figures;
    const figures = read(ferret, ended);
    const entry = { at: now, ended, figures };
    kept.delete(ferret);
    kept.set(ferret, entry);
    for (const oldest of kept.keys()) {
      if (kept.size <= maxEntries) break;
      kept.delete(oldest);
    }
    try {
      return await figures;
    } catch (failure) {
      if (kept.get(ferret) === entry) kept.delete(ferret);
      throw failure;
    }
  };
}

/** The sentence a member gets when its context was not read at all because the table reads only so many. */
export const unreadWhy = (limit: number): Pick<PackRow, 'contextWhy'> => ({
  contextWhy: `Not read: a pack table measures the first ${limit} ferrets only, to stay quick.`,
});
