import { defineConfig, type Loosens } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { BUDGET_PERIODS, BudgetSchema, TimeZoneSchema, usdWords } from './budget.ts';

/**
 * `config/usage.yaml` (§9.2): budgets per login, plus the two machine facts the feed and the days of a budget need.
 *
 * - `budgets`: a daily and/or weekly cap in US dollars per login id. Past a trigger nothing new starts on the login;
 *   past the hard limit its ferrets are stopped too (docs/budgets.md).
 * - `timeZone`: the zone a day and a week are counted in (absent: the host's own).
 * - `publicFeed`: whether `GET /usage` and `GET /metrics` answer a caller with no credential (off by default).
 */
export const UsageFileSchema = z.strictObject({
  budgets: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]*$/u), BudgetSchema).optional(),
  timeZone: TimeZoneSchema.optional(),
  publicFeed: z.boolean().optional(),
});
export type UsageFile = z.infer<typeof UsageFileSchema>;

/** `$5.00`: two decimals when that is the exact amount, else the number as written (`$5.004`, `$1e-21`), so rounding never hides a change. */
const amountWords = (amount: number): string => {
  const fixed = amount.toFixed(2);
  return Number(fixed) === amount ? usdWords(amount) : `$${String(amount)}`;
};

/**
 * One budget change in plain words, one short sentence with no full stop (a reader puts it in a list or in brackets), true for
 * every combination (docs/budgets.md): past the trigger nothing new starts, past the hard limit everything stops and nothing new
 * starts either. `now` absent: the limit is gone; `left` is what the OTHER level of the same period is in the new file. The
 * login id is never changed: the app compares these sentences exactly.
 */
const budgetChangeWords = (
  who: string,
  period: (typeof BUDGET_PERIODS)[number],
  level: 'trigger' | 'hard',
  was: number,
  now: number | undefined,
  left: number | undefined,
): string => {
  const unit = period === 'daily' ? 'a day' : 'a week';
  const old = `(was ${amountWords(was)})`;
  if (now !== undefined)
    return level === 'hard'
      ? `${who}: everything on it stops once ${amountWords(now)} ${unit} is spent ${old}`
      : `${who}: no new ferrets start once ${amountWords(now)} ${unit} is spent ${old}`;
  if (level === 'trigger')
    return left === undefined
      ? `${who}: new ferrets are no longer held back by a ${period} limit ${old}`
      : `${who}: new ferrets may start until the ${period} hard limit of ${amountWords(left)} ${old}`;
  return left === undefined
    ? `${who}: no ${period} limit stops it any more ${old}`
    : `${who}: running ferrets are no longer stopped by a ${period} limit ${old}`;
};

/**
 * A budget loosens when a limit goes up or goes away (a period dropped, a login's budget removed), ANY change of the time zone
 * (v4's rule: the first zone set, one changed, one removed), and the public feed
 * loosens when it is switched on. Adding or lowering a limit tightens. Today's `loginLoosening`, word for word, over the
 * per-login map.
 */
export const usageLoosens: Loosens<UsageFile> = (before, after) => {
  // A first file is compared against the defaults a missing file means: no budgets and a private feed. Only the budgets
  // are empty then (nothing to remove); the feed is not, so a first file that turns it on is a loosening.
  const sentences: string[] = [];
  for (const [id, was] of Object.entries(before?.budgets ?? {})) {
    const now = after?.budgets?.[id];
    for (const period of BUDGET_PERIODS)
      for (const level of ['trigger', 'hard'] as const) {
        const had = was[period]?.[level];
        if (had === undefined) continue;
        const has = now?.[period]?.[level];
        if (has === undefined || has > had) {
          const left = now?.[period]?.[level === 'hard' ? 'trigger' : 'hard'];
          sentences.push(budgetChangeWords(`Login ${id}`, period, level, had, has, left));
        }
      }
  }
  // A zone moves when every budget's day and week begin, so ANY change is held (v4's rule, word for word): the first
  // zone set included, and one removed. From the host's own zone (absent) to a zone where the next day has already begun
  // would reset a day that is over budget, and lift its hold, without the owner ever seeing it.
  if (after?.timeZone !== before?.timeZone)
    sentences.push(
      `budgets now reset in ${after?.timeZone ?? "the host's time zone"} instead of ${before?.timeZone ?? "the host's time zone"}`,
    );
  if (before?.publicFeed !== true && after?.publicFeed === true)
    sentences.push('the usage feed is served to callers with no credential');
  return sentences;
};

export const USAGE_CONFIG = defineConfig({
  file: 'usage.yaml',
  names: {
    'budgets.*.daily.trigger': 'Login *: dollars in a day after which nothing new starts',
    'budgets.*.daily.hard': 'Login *: dollars in a day after which its ferrets stop',
    'budgets.*.weekly.trigger': 'Login *: dollars in a week after which nothing new starts',
    'budgets.*.weekly.hard': 'Login *: dollars in a week after which its ferrets stop',
    timeZone: 'Time zone of a day and a week',
    publicFeed: 'Usage may be read without a login',
  },
  inForce: written => ({ timeZone: "this computer's own", publicFeed: false, ...written }),
  schema: UsageFileSchema,
  axis: 'configure',
  loosens: usageLoosens,
});
