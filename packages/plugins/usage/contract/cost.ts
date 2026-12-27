/**
 * `GET /v1/usage/cost[?under=<ferret>]` — what live sessions cost over the last hour, day and week (the rolling sums), per
 * session, per lead (with all its helpers: the pack), per login and per model.
 *
 * EVERY NUMBER IS AN API-EQUIVALENT ESTIMATE: the session's tokens priced at the model catalogs' list prices (the operator's
 * own rates win), never a bill. `estimate` is the literal `true` and `note` says so in a sentence, so no reader can print one
 * without it. A number that could not be stated says why: a call with no price is counted in `unpricedCalls` (its cost is NOT
 * in `usdMicros`), a session not read yet is `pending` with a sentence, never a made-up 0.
 *
 * Read from the same cached folds as the Context view (`contract/context.ts`): no transcript is read to answer it. A window's
 * edge is rounded out to 15 minutes.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { InstantSchema } from './common.ts';

const Count = z.number().int().nonnegative();

/** What the calls of one scope cost in one window. */
export const CostFigureSchema = z.strictObject({
  /** Whole USD micros of the priced calls. */
  usdMicros: Count,
  calls: Count,
  /** Calls with no price: their cost is NOT in `usdMicros`, so a non-zero count makes `usdMicros` a floor. */
  unpricedCalls: Count,
});
export type CostFigure = z.infer<typeof CostFigureSchema>;

export const COST_WINDOW_KEYS = ['1h', '24h', '7d'] as const;
export const CostWindowsSchema = z.strictObject({
  '1h': CostFigureSchema,
  '24h': CostFigureSchema,
  '7d': CostFigureSchema,
});
export type CostWindows = z.infer<typeof CostWindowsSchema>;

/** One row of a breakdown: the thing it is for (`id`), a readable `label`, how many sessions fed it, and its three windows. */
export const CostRowSchema = z.strictObject({
  id: z.string(),
  label: z.string(),
  sessions: Count,
  windows: CostWindowsSchema,
  /** Windows in which a session behind this row lost calls to its cell cap: those figures are floors. */
  floor: z.array(z.enum(COST_WINDOW_KEYS)).readonly().optional(),
});
export type CostRow = z.infer<typeof CostRowSchema>;

export const CostSessionSchema = z.strictObject({
  id: FerretIdSchema,
  name: z.string(),
  /** The lead whose pack it belongs to: the root of its lineage (itself for a lead). */
  lead: FerretIdSchema,
  login: z.string().nullable(),
  state: z.string(),
  /**
   * `read` and `partial` have figures; `pending` is queued for the reader and `unreadable` will not be read: `note` says why.
   * A `partial` session was read only so far (paused at a record it could not take, cut by a limit, still being read, or some
   * requests had incomplete usage): what it counted is a FLOOR, and if no call was counted yet there is NO figure, not a zero.
   */
  status: z.enum(['read', 'partial', 'pending', 'unreadable']),
  note: z.string().optional(),
  windows: CostWindowsSchema,
  /** The windows in which it lost calls to its cell cap (the oldest cells go first): those figures are floors; the run total is whole. */
  floor: z.array(z.enum(COST_WINDOW_KEYS)).readonly().optional(),
  /** Its whole run so far (every call it made), when its transcript has been read. */
  total: z.strictObject({ usdMicros: Count, calls: Count, unpricedCalls: Count }).nullable(),
});
export type CostSession = z.infer<typeof CostSessionSchema>;

export const LiveCostSchema = z.strictObject({
  v: z.literal(1),
  computedAt: InstantSchema,
  /** Always true: every figure here is an estimate at list prices. */
  estimate: z.literal(true),
  note: z.string(),
  windows: CostWindowsSchema,
  /** Windows in which any counted session lost calls to its cell cap: those totals are floors. */
  floor: z.array(z.enum(COST_WINDOW_KEYS)).readonly().optional(),
  sessions: z.array(CostSessionSchema).readonly(),
  leads: z.array(CostRowSchema).readonly(),
  logins: z.array(CostRowSchema).readonly(),
  models: z.array(CostRowSchema).readonly(),
  /** How much of what was asked has been read, and the sentence that says why not all of it (absent when all of it). */
  coverage: z.strictObject({
    sessions: Count,
    /** Sessions that have figures: read whole, or `partial`. */
    read: Count,
    /** Of those, the ones read only partly: their figures are floors, and with no counted call yet they are no figure at all. */
    partial: Count,
    pending: Count,
    unreadable: Count,
    /** Sessions left out of `sessions` to bound the answer (idle ones first); every total still counts them. */
    omitted: Count,
    /**
     * Sessions in scope that were never asked for, because the daemon keeps the figures of at most 2 000 sessions (the ones
     * running now, then the most recently active first; a requested root is always asked for). Their cost is NOT in any total.
     */
    notAsked: Count,
    why: z.string().optional(),
  }),
});
export type LiveCost = z.infer<typeof LiveCostSchema>;

/** The sentence every reader shows beside a cost from here. */
export const LIVE_COST_NOTE =
  'An API-equivalent estimate: each call’s tokens at list prices, not a bill. A call with no price is counted apart and its cost is left out.';

// ── how a figure is worded: one rule for every reader ──────────────────────────────────────────────────────────────────────

/**
 * What a figure IS, so no reader has to guess from a dollar amount: `none` (no call ran: a real, measured nothing),
 * `priced` (every call had a price), `floor` (some had none: the dollars are at least that much) and `unpriced` (calls ran
 * and not one had a price: there is NO dollar figure, and printing $0 would say the opposite of what is known).
 */
export type FigureKind = 'none' | 'priced' | 'floor' | 'unpriced';
export const figureKind = (figure: Pick<CostFigure, 'calls' | 'unpricedCalls'>): FigureKind =>
  figure.calls === 0
    ? 'none'
    : figure.unpricedCalls >= figure.calls
      ? 'unpriced'
      : figure.unpricedCalls > 0
        ? 'floor'
        : 'priced';

/** Sessions the totals do not include: not read yet, unreadable, or never asked for (past the daemon's cap). */
export const sessionsMissing = (coverage: LiveCost['coverage']): number =>
  coverage.pending + coverage.unreadable + coverage.notAsked;

/** Some session in the total was read only partly: what the total holds of it is a floor, and may be nothing yet. */
export const partlyRead = (coverage: LiveCost['coverage']): boolean => coverage.partial > 0;

/** No session has been read at all: every total is empty because nothing was looked at, not because nothing was spent. */
export const nothingRead = (coverage: LiveCost['coverage']): boolean => coverage.sessions > 0 && coverage.read === 0;

/**
 * A figure in words. `coverage` is given for a TOTAL (a sum over sessions) and left out for one session's own figure, whose
 * own `partial` read is said by the last argument. `detail` adds how much of a floor was priced, for a place with room (a line,
 * a card; a table cell has a footnote). A partly read figure with no counted call is "not counted yet", never ~$0: the read has
 * not got to a call, so nothing is known; with calls it is a floor.
 */
export function costWords(
  figure: CostFigure,
  coverage: LiveCost['coverage'] | undefined,
  usd: (micros: number) => string,
  detail = false,
  partial = false,
): string {
  if (coverage !== undefined && nothingRead(coverage))
    return coverage.unreadable === coverage.sessions ? 'not readable' : 'not read yet';
  const kind = figureKind(figure);
  const partly = partial || (coverage !== undefined && partlyRead(coverage));
  if (kind === 'none' && partly) return 'not counted yet';
  if (kind === 'unpriced')
    return detail ? `no list price for these ${String(figure.calls)} calls` : `no list price (${String(figure.calls)})`;
  const floor = kind === 'floor' || partly || (coverage !== undefined && sessionsMissing(coverage) > 0);
  const priced = figure.calls - figure.unpricedCalls;
  const parts = detail && kind === 'floor' ? ` (${String(priced)} of ${String(figure.calls)} calls priced)` : '';
  return `~${usd(figure.usdMicros)}${floor ? '*' : ''}${parts}`;
}
