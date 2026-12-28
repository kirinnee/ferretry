import { type AnalyticsModelAliasGroup, normalizeAnalyticsModelIdentity } from '../../../contract/index.ts';
import type { SessionSpend } from '../../../contract/index.ts';
import { callGapCode, isMissingPriceReason, unpricedModelOf } from '../context/call-cost.ts';
import { INCOMPLETE_USAGE_NOTE } from '../context/fold-state.ts';
import type { AnalyticsTranscriptFold } from './turn-fold.ts';

/**
 * What Context's fold says one finished ferret spent, read to its end: the figures {@link SessionSpend} carries, plus the one
 * model every request ran on (`undefined`: more than one, or not all of them are still on record).
 */
export interface WholeSpend {
  readonly spend: SessionSpend;
  readonly model: string | undefined;
  /**
   * The read went to the END of what there is to read, though its figures are a floor (a cache write with no split by lifetime, a
   * record that could not be read): READ TO ITS END is not EXACT. The row is made from it with its dollars left UNKNOWN.
   */
  readonly toEnd?: boolean;
  /** A floor made at a record that was not whole: the row is read again a few times, the last line may arrive a moment later. */
  readonly again?: boolean;
  /** Every request was turned away before a model ran (a login that failed, a usage limit): a total of 0, known and no gap. */
  readonly turnedAway?: true;
  /** The fold is a tool's usage report: it counts no prompts, so the turns are unknown (the ferret's own counter is used). */
  readonly toolReport?: boolean;
}

const NOTHING_SPENT = {
  pricingModel: null,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteInputTokens: 0,
  cacheWrite5mInputTokens: null,
  cacheWrite1hInputTokens: null,
  reasoningTokens: null,
  costUsdMicros: 0,
} as const;

/**
 * One Insights row's usage from the SAME fold the budget, Context and the live cost count: one rule for every number.
 *
 * Nothing here is a floor passed off as a total. A fold read only in part, a transcript that could not be read and a ferret
 * nobody reads for are refusals, which the index keeps apart from "spent nothing". Input is the UNCACHED input only (the
 * convention of every row), so the cache reads and writes are taken out of the fold's input figure; where the fold cannot
 * split the writes from the input (a fold kept before the field), the row is refused as ambiguous rather than guessed.
 * The turns are the PROMPTS the fold counts, never the model requests.
 */
export function foldFromSpend(
  whole: WholeSpend | undefined,
  aliasGroups: readonly AnalyticsModelAliasGroup[] = [],
): AnalyticsTranscriptFold {
  const none = { activeDurationMs: null, turns: null } as const;
  if (whole === undefined) return { usage: { kind: 'refused', reason: 'transcript_unresolved' }, activity: none };
  const { spend } = whole;
  if (spend.status === 'pending')
    return { usage: { kind: 'refused', reason: 'transcript_unresolved' }, activity: none };
  // A read to its end whose figures are a floor still makes a row, with the dollars said as unknown (a floor is never a total);
  // a read that stopped short makes none.
  // A floor: a read to its end whose figures are not exact, or an exact read in which some requests have no price (what IS known is
  // kept: "at least $1.14", not nothing). A row with no price at all stays unknown.
  const unpricedSome = 'cost' in spend && spend.cost.unpricedCalls > 0 && spend.cost.unpricedCalls < spend.calls;
  const floor = (spend.status === 'partial' && whole.toEnd === true) || (spend.status === 'read' && unpricedSome);
  if (spend.status !== 'read' && !(spend.status === 'partial' && whole.toEnd === true))
    return { usage: { kind: 'refused', reason: 'transcript_unreadable' }, activity: none };
  if (spend.calls === 0 && whole.turnedAway === true && spend.status === 'read')
    return {
      usage: { kind: 'usage', usage: NOTHING_SPENT },
      activity: { activeDurationMs: null, turns: spend.turns || null },
    };
  if (spend.calls === 0) return { usage: { kind: 'refused', reason: 'no_usage_evidence' }, activity: none };
  const write = spend.cacheWriteInputTokens;
  const uncached = write === undefined ? undefined : spend.inputTokens - spend.cachedInputTokens - write;
  if (
    write === undefined ||
    uncached === undefined ||
    uncached < 0 ||
    ![spend.outputTokens, write].every(Number.isSafeInteger)
  )
    return { usage: { kind: 'refused', reason: 'ambiguous_token_accounting' }, activity: none };
  // Only the price is in doubt when the read was whole, or when a tool's report states every token and just no split of its cache
  // writes. Any other floor (a damaged record, an earlier conversation, a last line still being written) may lack tokens.
  const wholeTokens =
    spend.status === 'read' ||
    (whole.toolReport === true && whole.again !== true && spend.note === INCOMPLETE_USAGE_NOTE);
  const identity = normalizeAnalyticsModelIdentity(whole.model, aliasGroups);
  const unpricedModel = spend.cost.unpricedCalls > 0 ? unpricedModelOf(spend.cost.why) : undefined;
  return {
    usage: {
      kind: 'usage',
      usage: {
        pricingModel: identity?.modelId ?? null,
        inputTokens: uncached,
        outputTokens: spend.outputTokens,
        cachedInputTokens: spend.cachedInputTokens,
        cacheWriteInputTokens: write,
        cacheWrite5mInputTokens: null,
        cacheWrite1hInputTokens: null,
        reasoningTokens: null,
        // Priced request by request in the fold. A request with no price makes the row unpriced, never a floor passed off as a total,
        // EXCEPT a floor row: the money that IS known is kept ("at least $45", not nothing); only a row with no price at all is unknown.
        // "At least $0" says nothing, so it is unknown too.
        costUsdMicros:
          (spend.cost.unpricedCalls === 0 || (floor && spend.cost.unpricedCalls < spend.calls)) &&
          !(floor && spend.cost.usdMicros === 0)
            ? spend.cost.usdMicros
            : null,
        ...(unpricedModel === undefined
          ? {}
          : { unpriced: { model: unpricedModel, reason: callGapCode(spend.cost.why) } }),
      },
      ...(floor ? { floor: true as const, ...(wholeTokens ? { wholeTokens: true as const } : {}) } : {}),
      ...(spend.cost.unpricedCalls > 0 && isMissingPriceReason(spend.cost.why) ? { unpriced: true as const } : {}),
      ...(floor && whole.again === true ? { again: true as const } : {}),
    },
    // A tool that reports no prompts (OpenCode, Copilot, Kiro, dsh, the Ferretry harness) has no prompt count in the fold: unknown,
    // so the ferret's own send counter is used, never a 0 passed off as a count.
    activity: { activeDurationMs: null, turns: spend.turns > 0 && whole.toolReport !== true ? spend.turns : null },
  };
}
