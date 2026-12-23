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
  resetsAt: z.string(),
});
const BudgetsSchema = z.looseObject({
  budgets: z.array(
    z.looseObject({
      login: z.string(),
      budget: z.looseObject({
        daily: PeriodSchema.optional(),
        weekly: PeriodSchema.optional(),
        partial: z.literal(true).optional(),
        unpriced: z.number().optional(),
      }),
    }),
  ),
});
export type BudgetsRead = z.infer<typeof BudgetsSchema>;

/** `GET /v1/usage/budgets` as far as the panel reads it, or `undefined` when it does not read. */
export function readBudgets(answer: unknown): BudgetsRead | undefined {
  const parsed = BudgetsSchema.safeParse(answer);
  return parsed.success ? parsed.data : undefined;
}

/** What the panel says. `held`: the login is still held by that limit (Resume is refused until the end). */
export interface BudgetStopWords {
  readonly held: boolean;
  readonly text: string;
}

const SPAN = { daily: 'today', weekly: 'this week' } as const;

/**
 * The words for `stop` against what the owner's budget view says NOW, the end in `zone` (the viewing device's own, named).
 * Still held by that period: the amount spent (a floor says "at least") and when it ends. Not held any more — the limit raised,
 * the period reset, the budget cleared — the sentence drops the "until" part and the amount, since it holds nothing.
 */
export function budgetStopWords(stop: BudgetStop, view: BudgetsRead, zone: string): BudgetStopWords {
  const limit = `${stop.login} hit its ${stop.period} spend limit of ${usdWords(stop.hardUsd)}.`;
  const entry = view.budgets.find(row => row.login === stop.login);
  const period = entry?.budget[stop.period];
  if (entry === undefined || period === undefined || period.level === 'ok')
    return { held: false, text: `${limit} It no longer holds the login.` };
  const spent = `Spent ${budgetAmountWords(usdWords(period.spentUsd), budgetIsFloor(entry.budget))} ${SPAN[stop.period]}.`;
  return { held: true, text: `${limit} ${spent} Held until ${budgetResetWords(Date.parse(period.resetsAt), zone)}.` };
}
