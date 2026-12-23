/**
 * WHAT A FERRET STOPPED BY A BUDGET SAYS, in plain words (docs/budgets.md): that a spend limit stopped it, which login and
 * which limit (daily or weekly, how many dollars), how much was spent, and when the hold ends — in the zone of the device that
 * shows the page. Pure words over two reads the Usage half already makes: the ferret's own cause record and the budget view.
 *
 * Both are read LOOSELY (only the members used, extra members ignored): a page opened before a daemon update must not refuse
 * a whole answer for a member it has never heard of. The amount spent is the OWNER's own read of the budget, never the stop
 * reason (every ferret can read the cause record, and it carries no amount).
 */

import { z } from 'zod';
import {
  type BudgetPeriod,
  budgetAmountWords,
  budgetIsFloor,
  budgetResetWords,
  parseBudgetStopReason,
  usdWords,
} from '../../contract/index.ts';

/** The one cause line the stop is read from, narrowed to what is used. */
const CauseLineSchema = z.looseObject({
  act: z.string(),
  actor: z.looseObject({ kind: z.string(), id: z.string().optional() }),
  reason: z.string(),
});
const CausesSchema = z.looseObject({ causes: z.array(CauseLineSchema) });

/** What stopped it: the login, the hard limit it passed and which period that limit is of. */
export interface BudgetStop {
  readonly login: string;
  readonly hardUsd: number;
  readonly period: BudgetPeriod;
}

/**
 * The budget stop a ferret is stopped by NOW: its newest cause line is a stop by Usage with a budget's reason. A revive or a start
 * after it, a stop by anyone else, or an answer that does not read is no budget stop — never a guess.
 */
export function budgetStopOf(answer: unknown): BudgetStop | undefined {
  const parsed = CausesSchema.safeParse(answer);
  if (!parsed.success) return undefined;
  const newest = parsed.data.causes.at(-1);
  if (newest?.act !== 'stop' || newest.actor.kind !== 'plugin' || newest.actor.id !== 'usage') return undefined;
  return parseBudgetStopReason(newest.reason);
}

const PeriodSchema = z.looseObject({
  spentUsd: z.number(),
  level: z.enum(['ok', 'over_trigger', 'over_hard']),
});
/** What holds a login: the daemon's own pause (the period, the limit reached, when it ends), as the row's `pause` carries it. */
const PauseSchema = z.looseObject({
  pause: z.looseObject({
    period: z.enum(['daily', 'weekly']),
    limitUsd: z.number(),
    resetsAtMs: z.number(),
  }),
});
const BudgetsSchema = z.looseObject({
  /** What is IN EFFECT: a login named here still has a budget, whether or not the meter has a row for it yet. */
  limits: z.record(z.string(), z.unknown()),
  budgets: z.array(
    z.looseObject({
      login: z.string(),
      budget: z.looseObject({
        daily: PeriodSchema.optional(),
        weekly: PeriodSchema.optional(),
        partial: z.literal(true).optional(),
        unpriced: z.number().optional(),
        measured: z.boolean().optional(),
      }),
      pause: PauseSchema.optional(),
    }),
  ),
});
export type BudgetsRead = z.infer<typeof BudgetsSchema>;

/** `GET /v1/usage/budgets` as far as the panel reads it, or `undefined` when it does not read. */
export function readBudgets(answer: unknown): BudgetsRead | undefined {
  const parsed = BudgetsSchema.safeParse(answer);
  return parsed.success ? parsed.data : undefined;
}

/**
 * What the panel says. `held`: the login is held now (Resume is refused until the end); `free`: nothing holds it; `unknown`: the
 * meter has no row for it yet (the first minute after a restart), so the page makes no claim either way.
 */
export interface BudgetStopWords {
  readonly state: 'held' | 'free' | 'unknown';
  readonly text: string;
}

const SPAN = { daily: 'today', weekly: 'this week' } as const;

/**
 * The words for `stop` against what the owner's budget view says NOW, the end in `zone` (the viewing device's own, named).
 * WHAT HOLDS THE LOGIN is the daemon's own `pause` on its row, never the level of the period that stopped the ferret: a day that
 * reset can leave the weekly limit holding it, and a restored hold stands while the amount is still unmeasured.
 *
 * - held by the limit that stopped it: the amount (a floor says "at least"; one not measured yet is not said) and the end;
 * - held by another limit: both are named, with the end that holds;
 * - a row with no pause, or no limits left at all: "It no longer holds the login", no amount and no "until";
 * - no row yet but the login still has limits: only the first sentence.
 */
export function budgetStopWords(stop: BudgetStop, view: BudgetsRead, zone: string): BudgetStopWords {
  const limit = `${stop.login} hit its ${stop.period} spend limit of ${usdWords(stop.hardUsd)}.`;
  const entry = view.budgets.find(row => row.login === stop.login);
  if (entry === undefined)
    return Object.hasOwn(view.limits, stop.login)
      ? { state: 'unknown', text: limit }
      : { state: 'free', text: `${limit} It no longer holds the login.` };
  const pause = entry.pause?.pause;
  if (pause === undefined) return { state: 'free', text: `${limit} It no longer holds the login.` };
  const until = budgetResetWords(pause.resetsAtMs, zone, pause.period);
  if (pause.period !== stop.period)
    return {
      state: 'held',
      text: `${limit} Now its ${pause.period} limit of ${usdWords(pause.limitUsd)} holds it until ${until}.`,
    };
  const own = entry.budget[stop.period];
  const spent =
    entry.budget.measured === true && own !== undefined && own.level !== 'ok'
      ? ` Spent ${budgetAmountWords(usdWords(own.spentUsd), budgetIsFloor(entry.budget))} ${SPAN[stop.period]}.`
      : '';
  return { state: 'held', text: `${limit}${spent} Held until ${until}.` };
}
