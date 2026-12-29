/**
 * WHY A SESSION HAS NO COST, in one sentence a person can act on: the ONE place the words live. The app and `fy` both read it, so
 * a reason is never said two ways and never as a bare "unpriced". The daemon names the evidence gap (`AnalyticsRawSession.costGap`,
 * the reasons of `AnalyticsPricingUnknownReason` and the index's own); this names it for a screen, with the model's name when the
 * row has one. An unknown reason is shown as itself: a new daemon reason stays readable on an old page. Pure, no import.
 */

/** What a row says about itself that the sentence may use: the model the transcript named and the agent that wrote it. */
export interface CostGapAbout {
  readonly model?: string | null | undefined;
  readonly harness?: string | null | undefined;
}

/** What each agent is known NOT to tell in its own surface, said once. Only the agents measured on a rig appear. */
const NO_TOKENS_BY_HARNESS: Readonly<Record<string, string>> = {
  kiro: 'Kiro tells no tokens in a terminal pane, so there is nothing to price',
  antigravity: 'Antigravity told no tokens: it sends them only at the end of a turn, and not at all in a terminal pane',
};

const named = (model: string | null | undefined): string =>
  model === null || model === undefined || model.trim() === '' ? 'its model' : model.trim();

const FIXED: Readonly<Record<string, string>> = {
  transcript_unresolved: 'its transcript was not found',
  transcript_unreadable: 'its transcript could not be read',
  transcript_damaged: 'its transcript is damaged',
  transcript_incomplete: 'its transcript is still being read',
  ambiguous_token_accounting: 'its token counts do not add up',
  invalid_created_at: 'its start time could not be read',
  incomplete_token_counts: 'its token counts are incomplete',
  invalid_token_counts: 'its token counts are invalid',
  // Kept for rows an older daemon stored: a cache count over the input is no longer a refusal.
  negative_uncached_input: 'its token counts are inconsistent',
  missing_anthropic_cache_write_split: 'the transcript does not split cache writes by lifetime',
  inconsistent_anthropic_cache_write_split: 'the transcript splits cache writes inconsistently',
  invalid_rate_table: 'the price table is invalid',
  cost_out_of_range: 'the cost is too large to count',
  several_models: 'it ran on several models, so no single price fits; priced call by call where the read has them',
  unknown: 'no reason was recorded',
};

const NO_LIST_PRICE = 'no_list_price|';

/**
 * The gap of a model whose maker's catalog states WHY it has no list price: one string that carries the model and the reason, so the
 * ordinary count per reason keeps two such models apart and an older page still shows something readable.
 */
export const noListPriceGap = (model: string, why: string): string => `${NO_LIST_PRICE}${model}|${why}`;

/**
 * Whether a price typed in by the owner is all a session with this gap lacks: its model is on no list, its maker says why there is no
 * price, or two lists disagree (the owner's own price stands before every list). Any other gap is about the session's tokens.
 */
export const isPriceAllThatIsMissing = (gap: string | null | undefined): boolean =>
  gap === 'unknown_pricing_model' || gap === 'conflicting_list_prices' || gap?.startsWith(NO_LIST_PRICE) === true;

/** The sentence for a gap `reason`, with `about` naming the model and the agent. Never empty. */
export function costGapSentence(reason: string, about: CostGapAbout = {}): string {
  if (reason.startsWith(NO_LIST_PRICE)) {
    const [model = '', ...why] = reason.slice(NO_LIST_PRICE.length).split('|');
    return `No list price for ${named(model)}. ${why.join('|')}`;
  }
  switch (reason) {
    case 'unknown_pricing_model':
      return `No list price for ${named(about.model)}`;
    case 'missing_pricing_model':
      return 'The transcript names no model, so no price can be chosen';
    case 'pricing_outside_validity_window':
      return `No price for ${named(about.model)} was in force that day`;
    case 'conflicting_list_prices':
      return `No list price for ${named(about.model)}: two lists state different prices and its maker states none to settle it`;
    case 'missing_cache_write_rate':
      return `The price list has no cache-write price for ${named(about.model)}`;
    case 'missing_reasoning_rate':
      return `The price list has no reasoning price for ${named(about.model)}`;
    case 'no_usage_evidence': {
      const harness = about.harness?.toLowerCase() ?? '';
      const known = NO_TOKENS_BY_HARNESS[harness];
      return known === undefined
        ? 'The transcript records no usage'
        : `${known[0]?.toUpperCase() ?? ''}${known.slice(1)}`;
    }
    default: {
      const words = FIXED[reason];
      const text = words ?? reason.replaceAll('_', ' ');
      return `${text[0]?.toUpperCase() ?? ''}${text.slice(1)}`;
    }
  }
}

/**
 * Why a session's cost is "at least" (`AnalyticsRawSession.costFloor`), in a sentence a person can act on; `model` is its name. An
 * unknown reason is shown as itself. Never empty.
 */
export function costFloorSentence(reason: string, about: CostGapAbout = {}): string {
  if (reason.startsWith(MODEL_WITHOUT_PRICE))
    return `No list price for ${named(reason.slice(MODEL_WITHOUT_PRICE.length))}, so its part is left out: at least this much`;
  const model = named(about.model);
  switch (reason) {
    case 'long_prompt':
      return `A request may have gone over the long-prompt size of ${model}, where the whole request costs more: at least this much`;
    case 'price_changed':
      return `The price of ${model} changed while this ran, and the lower price is counted: at least this much`;
    case COUNTED_AT_LEAST:
      return 'Part of it could not be counted exactly: at least this much';
    default:
      return `${reason.replaceAll('_', ' ')}: at least this much`;
  }
}

/** The reason a floor carries when the WHOLE count is one (`AnalyticsRawSession.atLeast`), beside the price's own reasons. */
const COUNTED_AT_LEAST = 'counted_at_least';
/** The reason when a model of the session has no price: it carries the model, so the ordinary count per reason keeps two apart. */
const MODEL_WITHOUT_PRICE = 'model_without_price|';

/**
 * Why a row's cost is "at least", whichever of its two marks says so: the price's own (`costFloor`) or the count's (`atLeast`);
 * `undefined` when it is exact. The ONE place that reads both, so every screen says one thing for both.
 */
export const costFloorReason = (row: {
  readonly costFloor?: string | undefined;
  readonly atLeast?: boolean | undefined;
  readonly unpricedModel?: string | undefined;
}): string | undefined => {
  if (row.costFloor !== undefined) return row.costFloor;
  if (row.atLeast !== true) return undefined;
  return row.unpricedModel === undefined ? COUNTED_AT_LEAST : `${MODEL_WITHOUT_PRICE}${row.unpricedModel}`;
};

/** The sessions of an answer counted by the older rules: those still to be counted again, and those that cannot be. */
export interface OldCounts {
  readonly waiting: number;
  readonly kept: number;
}

/** Reads both from an answer's `scope` (a daemon that does not say has none). */
export const oldCountsOf = (scope: {
  readonly countedOldWay?: number | undefined;
  readonly oldWayKept?: number | undefined;
}): OldCounts => {
  const kept = scope.oldWayKept ?? 0;
  return { waiting: Math.max(0, (scope.countedOldWay ?? 0) - kept), kept };
};

/**
 * The ONE line beside a total that holds sessions counted by the older rules: how many wait and that the numbers move until then;
 * once none waits, how many keep the older count for good. `null` when there is neither, so the line goes away by itself.
 */
export function notCountedAgainLine({ waiting, kept }: OldCounts): string | null {
  if (waiting > 0)
    return `${String(waiting)} ${waiting === 1 ? 'session is' : 'sessions are'} not counted again yet, so these numbers will still change.`;
  if (kept > 0)
    return kept === 1
      ? '1 session keeps an older count: its conversation cannot be read any more, or its model has no price now.'
      : `${String(kept)} sessions keep an older count: their conversations cannot be read any more, or their models have no price now.`;
  return null;
}

/**
 * A cost on a login that is NOT billed per token (a plan, or Copilot's premium requests) as what it is: a VALUE at list price, never a
 * bill. `usd` is the amount already written ("$4.10"). Copilot adds what it does count, so the number is not mistaken for its bill.
 */
export function listPriceWorth(usd: string, harness?: string | null): string {
  const worth = `worth ${usd} at list price`;
  return harness?.toLowerCase() === 'copilot' ? `${worth}. Copilot counts premium requests.` : worth;
}

/** What the login is to the money, as the daemon states it; `undefined` when the login is not known. */
export type LoginBilling = 'plan' | 'key' | undefined;

/**
 * The cost of a ferret in words, by what its login IS: a plan (or Copilot's premium requests) shows list price as a value ("worth
 * $4.10 at list price"), a key paid by use shows the plain amount, and a login not known shows the amount with "at list price" so it
 * is never read as a bill. `usd` is the amount already written.
 */
export function costOfLoginWords(usd: string, billing: LoginBilling, harness?: string | null): string {
  if (billing === 'plan' || harness?.toLowerCase() === 'copilot') return listPriceWorth(usd, harness);
  return billing === 'key' ? usd : `${usd} at list price`;
}
