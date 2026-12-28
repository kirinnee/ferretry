/**
 * What the Budgets tab SAYS — the pure half (docs/budgets.md). Today's budget functions of the Sign-ins tab's
 * `credentials-model.ts`, over the Logins contract's budget views. Every sentence a person reads is pinned by a
 * test, so the editor, the meter and the chip cannot word one budget two ways.
 */

import type { LoginBudget, LoginBudgetLevel, LoginBudgetPeriodView } from '@ferretry/plugin-logins/contract';
import { viewerZoneLabel } from '@ferretry/app';
import { budgetAmountWords, budgetCannotBeJudged, budgetIsFloor, budgetSpan, usdWords } from '../../contract/index.ts';

/** A zone as a person reads it: the short label first ("PST, America/Los_Angeles"), the label alone when it is the name. */
const zoneWords = (zone: string): string => {
  // A zone the browser does not know has no short label: it is said by its name (the sentence must still read).
  let label = '';
  try {
    label = viewerZoneLabel({ timeZone: zone });
  } catch {
    label = '';
  }
  return label === '' || label === zone ? zone : `${label}, ${zone}`;
};

const ucfirst = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const plural = (count: number, one: string, many = `${one}s`): string => `${String(count)} ${count === 1 ? one : many}`;

/**
 * `resets Sat` — a reset in the zone the budget is counted in, never the reader's. A budget resets at local
 * midnight, so the time is said only when it is not midnight (a zone whose clocks skip it): `resets Sun 01:00`.
 */
const budgetResetWords = (resetsAt: string, zone: string): string =>
  `resets ${new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(Date.parse(resetsAt))
    .replace(/ 00:00$/u, '')}`;

/**
 * The two periods, as a meter labels them: short enough for the label column the 5h/Week quota bars use, so
 * a login's budget bars start and end exactly where its quota bars do, and marked as money beside them.
 */
const BUDGET_PERIOD_LABELS = { daily: '$/day', weekly: '$/week' } as const;
type BudgetPeriodKey = keyof typeof BUDGET_PERIOD_LABELS;

/**
 * How far past the higher limit a budget bar reaches. A fifth beyond it keeps the hard limit's mark INSIDE
 * the bar, where it can be seen: a mark at the very end of a clipped bar is a mark nobody sees.
 */
const BUDGET_BAR_HEADROOM = 1.2;

/** One period of a budget, as the meter draws it. */
export interface BudgetMeterRow {
  /** "$/day", "$/week". */
  readonly label: string;
  /** "$12.40 of $40.00 · resets Sat". */
  readonly words: string;
  /** The spend as a whole percent of the bar, which reaches a fifth past the higher limit. */
  readonly fillPercent: number;
  /** The trigger on that same scale, when the period has one. */
  readonly triggerPercent: number | null;
  /** The hard limit on that same scale, when the period has one. */
  readonly hardPercent: number | null;
  readonly level: LoginBudgetLevel;
}

const meterRow = (
  period: BudgetPeriodKey,
  view: LoginBudgetPeriodView,
  zone: string,
  floor: boolean,
): BudgetMeterRow => {
  // A period always has at least one of the two levels; the bar reaches a fifth past the higher one.
  const scale = Math.max(view.trigger ?? 0, view.hard ?? 0) * BUDGET_BAR_HEADROOM;
  const percent = (amount: number): number => Math.min(100, Math.round((amount / scale) * 100));
  const ofWords =
    view.trigger === undefined ? `of ${usdWords(view.hard as number)} hard` : `of ${usdWords(view.trigger)}`;
  return {
    label: BUDGET_PERIOD_LABELS[period],
    // A floor is said as one: the amount is at least what it shows.
    words: `${ucfirst(budgetAmountWords(usdWords(view.spentUsd), floor))} ${ofWords} · ${budgetResetWords(view.resetsAt, zone)}`,
    fillPercent: percent(view.spentUsd),
    triggerPercent: view.trigger === undefined ? null : percent(view.trigger),
    hardPercent: view.hard === undefined ? null : percent(view.hard),
    level: view.level,
  };
};

/** A budget's periods, one bar each, in the order they reset: today, then this week. */
export const budgetMeterRows = (budget: LoginBudget): readonly BudgetMeterRow[] =>
  (Object.keys(BUDGET_PERIOD_LABELS) as readonly BudgetPeriodKey[]).flatMap(period =>
    budget[period] === undefined
      ? []
      : [meterRow(period, budget[period] as LoginBudgetPeriodView, budget.timeZone, budgetIsFloor(budget))],
  );

/** The badge a budget holds a login under, or `null` while it is within every one of its budgets. */
export const budgetChip = (
  budget: LoginBudget | undefined,
): { readonly label: string; readonly tone: 'warn' | 'err' } | null => {
  if (budget === undefined || budget.level === 'ok') return null;
  // The words are the two holds of docs/budgets.md: what each level stops.
  return budget.level === 'over_hard'
    ? { label: 'Hard limit — ferrets stopped', tone: 'err' }
    : { label: 'Over budget — not routing', tone: 'warn' };
};

/**
 * What the spend IS and IS NOT, under the bars: this machine's only, the requests no price covers,
 * and whether the meter has counted this login's sessions yet.
 */
export const budgetScopeNote = (budget: LoginBudget, machineName: string): string => {
  const cannotBeJudged = budgetCannotBeJudged(budget.unpriced, budget.requests ?? 0);
  return [
    `Spent on ${machineName} only`,
    // What the amount leaves out, said where it is read: a sub-agent's own transcript is not read yet.
    'Sub-agents are not counted yet',
    ...(budget.unpriced > 0
      ? [
          `${plural(budget.unpriced, 'request')} without a price, so the amount is at least that and the hard limit can act late`,
        ]
      : []),
    // Most requests have no price: the bar is a floor that says nothing, so it must not read as calm.
    ...(cannotBeJudged === undefined ? [] : [cannotBeJudged]),
    ...(budget.measured ? [] : ['Counting…']),
    // A ferret not read yet, read only in part, or with cells lost: the amount is at least what it says.
    ...(budget.partial === true ? ['Some older use is not counted, so the hard limit can act late'] : []),
  ].join(' · ');
};

/**
 * The hour a day ends, in the READER's zone: "The day ends at 4:00 PM." or, when that is the reader's own midnight, "The day ends at
 * midnight." The instant is the budget's own next reset when it has one, else the next midnight of the zone the days are counted in
 * (summer time and half-hour zones come out of the instant itself). `undefined` when a zone is not one the browser knows: the
 * sentence is then left out and the rest still reads.
 */
const dayEndsWords = (endMs: number, readerZone: string): string | undefined => {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: readerZone,
      hour: 'numeric',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(endMs);
    const hour = Number(parts.find(part => part.type === 'hour')?.value);
    const minute = Number(parts.find(part => part.type === 'minute')?.value);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return undefined;
    if (hour === 0 && minute === 0) return 'The day ends at midnight.';
    return `The day ends at ${String(hour % 12 === 0 ? 12 : hour % 12)}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}.`;
  } catch {
    return undefined;
  }
};

/**
 * Where a budget's days are counted, and where THAT comes from: the zone `usage.yaml` names, or
 * this machine's own — which is what saving from here replaces with `deviceZone` (docs/budgets.md).
 */
export const budgetZoneWords = (
  budget: LoginBudget | undefined,
  deviceZone: string,
  /** The zone `usage.yaml` names IN EFFECT (never the meter's): `undefined` when it names none. */
  zoneNamed?: string,
  /** A time zone already waits for the owner: a save from here would not send this device's, so it is not promised. */
  zoneWaiting = false,
  /** The page's clock, for the day's end when the budget has no reset of its own yet. */
  nowMs: number = Date.now(),
): string => {
  // The zone the days are counted in: the file's, else the machine's own (the meter's); with no budget yet, the zone a save from here writes.
  const countedIn = zoneNamed ?? budget?.timeZone ?? deviceZone;
  const reset = budget?.daily === undefined ? Number.NaN : Date.parse(budget.daily.resetsAt);
  let endMs = reset;
  if (!Number.isFinite(endMs)) {
    try {
      endMs = budgetSpan('daily', nowMs, countedIn).endMs;
    } catch {
      endMs = Number.NaN;
    }
  }
  // The hour comes FIRST, in the reader's own zone: nobody should have to work it out from "UTC" or "Asia/Singapore".
  const ends = Number.isFinite(endMs) ? dayEndsWords(endMs, deviceZone) : undefined;
  const head = ends === undefined ? '' : `${ends} `;
  if (zoneNamed !== undefined)
    return `${head}Days are counted in ${zoneNamed} (written in usage.yaml); weeks start on Monday.`;
  if (zoneWaiting)
    return budget === undefined
      ? `${head}Weeks start on Monday. A time zone is waiting for you.`
      : `${head}Days are counted in ${budget.timeZoneSet ? 'this machine’s own zone' : `${budget.timeZone}, this machine’s own zone`}; weeks start on Monday. A time zone is waiting for you.`;
  if (budget === undefined)
    return `${head}Days are counted in your zone (${zoneWords(deviceZone)}) once you save, weeks start on Monday; it is written to usage.yaml.`;
  // The file names none: the meter's zone is the machine's own, unless it was measured under a zone that has just gone (then it is not named).
  const own = budget.timeZoneSet ? 'this machine’s own zone' : `${budget.timeZone}, this machine’s own zone`;
  return `${head}Days are counted in ${own}; weeks start on Monday. Saving here writes yours (${zoneWords(deviceZone)}).`;
};

/**
 * What a login's meter draws: the SPEND, the reset times and the level from the last measurement, but the LIMITS from what is in
 * effect (the measurement lags a save, so its limits can be the ones just replaced). A period the measurement has not seen yet is
 * not drawn; a period no longer in effect is not drawn either.
 */
export const budgetInEffectView = (
  measured: LoginBudget | undefined,
  limits: BudgetLimits | undefined,
): LoginBudget | undefined => {
  if (measured === undefined || limits === undefined) return undefined;
  const period = (key: BudgetPeriodKey): Partial<LoginBudget> => {
    const wanted = limits[key];
    const seen = measured[key];
    if (wanted === undefined || seen === undefined) return {};
    const { trigger: _t, hard: _h, ...rest } = seen;
    return {
      [key]: {
        ...rest,
        ...(wanted.trigger === undefined ? {} : { trigger: wanted.trigger }),
        ...(wanted.hard === undefined ? {} : { hard: wanted.hard }),
      },
    };
  };
  const { daily: _d, weekly: _w, ...rest } = measured;
  const view: LoginBudget = { ...rest, ...period('daily'), ...period('weekly') };
  return view.daily === undefined && view.weekly === undefined ? undefined : view;
};

/** One level of the editor: the text of a dollar amount, empty for no limit. */
export interface BudgetDraft {
  readonly dailyTrigger: string;
  readonly dailyHard: string;
  readonly weeklyTrigger: string;
  readonly weeklyHard: string;
}

/** A budget as it is written to the login's file: one or two periods, each with at least one level. */
export interface BudgetLimits {
  readonly daily?: { readonly trigger?: number; readonly hard?: number };
  readonly weekly?: { readonly trigger?: number; readonly hard?: number };
}

const amountText = (amount: number | undefined): string => (amount === undefined ? '' : String(amount));

/** The editor's fields from a login's limits (the version IN EFFECT, or a waiting one); all empty when there are none. */
export const limitsDraft = (limits: BudgetLimits | undefined): BudgetDraft => ({
  dailyTrigger: amountText(limits?.daily?.trigger),
  dailyHard: amountText(limits?.daily?.hard),
  weeklyTrigger: amountText(limits?.weekly?.trigger),
  weeklyHard: amountText(limits?.weekly?.hard),
});

/** The four fields, in the order the editor draws them. */
export const DRAFT_KEYS: readonly (keyof BudgetDraft)[] = ['dailyTrigger', 'dailyHard', 'weeklyTrigger', 'weeklyHard'];

/** Said BEFORE the press, only when something waits for THIS login: the save replaces it (the person's newer word wins). */
export const REPLACES_WAITING_WORDS = 'A change is waiting for this login. Saving replaces it.';

/** Said when something waits for THIS login and nothing is typed: there is nothing to save, so the way to refuse it is the button. */
export const KEEP_WAITING_WORDS =
  'A change is waiting for this login. Keep what is in effect to take it out of the file.';

/** The button that refuses it: `Keep $300` for one field, `Keep what is in effect` for several (or for a field with no limit). */
export const keepLabel = (waiting: Partial<Record<keyof BudgetDraft, string>>, inEffect: BudgetDraft): string => {
  const keys = DRAFT_KEYS.filter(key => waiting[key] !== undefined);
  const only = keys.length === 1 ? inEffect[keys[0] as keyof BudgetDraft] : undefined;
  return only === undefined || only === '' ? 'Keep what is in effect' : `Keep $${only}`;
};

/** What stands beside a field whose waiting value differs from the one in effect. */
export const waitingLimitWords = (value: string): string =>
  value === '' ? 'Waiting for you: no limit' : `Waiting for you: $${value}`;

/** A field's dollars: `undefined` when empty, `NaN` when it is not a positive amount. Takes a `$`. */
const parseBudgetAmount = (text: string): number | undefined => {
  const trimmed = text.trim().replace(/^\$/u, '');
  if (trimmed === '') return undefined;
  const amount = Number(trimmed);
  return Number.isFinite(amount) && amount > 0 ? amount : Number.NaN;
};

/**
 * One period of a draft as typed numbers, `undefined` where a field is empty. A field that is not a
 * positive amount stays `NaN` here; {@link budgetDraftProblem} is what says it cannot be saved.
 */
const draftLevels = (
  draft: BudgetDraft,
  period: BudgetPeriodKey,
): { readonly trigger?: number; readonly hard?: number } => {
  const trigger = parseBudgetAmount(period === 'daily' ? draft.dailyTrigger : draft.weeklyTrigger);
  const hard = parseBudgetAmount(period === 'daily' ? draft.dailyHard : draft.weeklyHard);
  if (trigger === undefined && hard === undefined) return {};
  return { ...(trigger === undefined ? {} : { trigger }), ...(hard === undefined ? {} : { hard }) };
};

/** Why the editor cannot save this draft, or `null` when it can. All four empty is a removal, not a problem. */
export const budgetDraftProblem = (draft: BudgetDraft): string | null => {
  for (const period of ['daily', 'weekly'] as const) {
    const { trigger, hard } = draftLevels(draft, period);
    if (trigger !== undefined && Number.isNaN(trigger)) return 'Give every limit as dollars above 0, like 40 or 12.50.';
    if (hard !== undefined && Number.isNaN(hard)) return 'Give every limit as dollars above 0, like 40 or 12.50.';
    if (trigger !== undefined && hard !== undefined && hard < trigger)
      return `The ${period} hard limit must not be below its trigger.`;
  }
  return null;
};

/** The draft as the login's `budget` key: `undefined` removes the budget, an empty period leaves it out. */
export const budgetOfDraft = (draft: BudgetDraft): BudgetLimits | undefined => {
  const daily = draftLevels(draft, 'daily');
  const weekly = draftLevels(draft, 'weekly');
  const empty = (levels: { readonly trigger?: number; readonly hard?: number }): boolean =>
    levels.trigger === undefined && levels.hard === undefined;
  return empty(daily) && empty(weekly)
    ? undefined
    : { ...(empty(daily) ? {} : { daily }), ...(empty(weekly) ? {} : { weekly }) };
};

/** Whether the draft differs from the limits IN EFFECT (never from the meter's last measurement). */
export const budgetDraftChanged = (draft: BudgetDraft, limits: BudgetLimits | undefined): boolean =>
  JSON.stringify(budgetOfDraft(draft) ?? null) !== JSON.stringify(budgetOfDraft(limitsDraft(limits)) ?? null);
