/** The same measured amount and limit in a stop, its item, the card and a refused start. */
export { MONEY_CHANGE_USUAL } from '@ferretry/plugin-board/contract';
import { nameList } from './ferret-words.ts';
export const specMoneySteps = [
  'Press New spec.',
  'Approve it with a higher amount.',
  'Come back here and press Go on.',
] as const;
export const SPEC_MONEY_RECOVERY = `${specMoneySteps.map((step, index) => `${index + 1}. ${step}`).join('\n')}\nWhat this task used today counts toward the new amount.`;

export function moneyLimitSentence(
  scope: 'run' | 'task-day' | 'project-day' | 'machine-day',
  usedUsd: number,
  limitUsd: number,
  setBy?: string,
): string {
  const used = `$${usedUsd.toFixed(2)}`;
  const limit = `$${limitUsd.toFixed(2)}`;
  if (setBy === 'spec') return `Used ${used}. The spec allows ${limit}.`;
  const owner =
    scope === 'run'
      ? 'one run'
      : scope === 'task-day'
        ? 'this task'
        : scope === 'project-day'
          ? 'this project'
          : 'all loops on this computer';
  if (scope !== 'run') {
    const subject =
      scope === 'task-day' ? 'This task' : scope === 'project-day' ? 'This project' : 'All loops on this computer';
    return `${subject} used ${used} today. ${scope === 'machine-day' ? 'Their' : 'Its'} limit is ${limit} a day.`;
  }
  return `Used ${used}. The limit for ${owner} is ${limit}${scope === 'run' ? '' : ' a day'}.`;
}

/** What one ferret may still spend: a reserve is kept for each ferret that has started (a tenth of the limit, at most $1.11). */
export const MONEY_RESERVE_USD = 1.11;
export const reserveFor = (limitUsd: number): number => Math.min(MONEY_RESERVE_USD, limitUsd / 10);
const cents = (usd: number): number => Math.round(usd * 100);
/**
 * Do `count` more reserves still fit under the limit? The ONE answer for the decision, the item and the card, in cents, as the amounts are
 * shown: 3 − 2.7 is 0.2999… to a computer. A limit that would be exactly full does NOT fit ($2.70 of $3.00 with a reserve of $0.30).
 */
export const reservesFit = (usedUsd: number, limitUsd: number, count = 1, reserveUsd = reserveFor(limitUsd)): boolean =>
  cents(usedUsd) + cents(reserveUsd) * count < cents(limitUsd);

type Scope = 'run' | 'task-day' | 'project-day' | 'machine-day';
const subjectOf = (scope: Exclude<Scope, 'run'>): string =>
  scope === 'task-day' ? 'This task' : scope === 'project-day' ? 'This project' : 'All loops on this computer';
/** "Used $2.80 of $3.00." for one run; "This project used $8.10 of $10.00 today." for a day. */
const usedLine = (scope: Scope, usedUsd: number, limitUsd: number): string =>
  scope === 'run'
    ? `Used $${usedUsd.toFixed(2)} of $${limitUsd.toFixed(2)}.`
    : `${subjectOf(scope)} used $${usedUsd.toFixed(2)} of $${limitUsd.toFixed(2)} today.`;

/**
 * Who reads a refusal, and so what comes next. ONE rule for every door: "by itself" is said only where something keeps the start.
 * `lead`: the runner's saved seat, asked again at every look. `ferret`: a start or resume by hand (`fy new`), kept by nobody.
 * `rounds`: `fy round start` or the app, kept by nobody. `card`: the card of a stopped task, where the owner presses Go on.
 */
export type MoneyNext = 'lead' | 'ferret' | 'rounds' | 'card';
/** When it is worth asking again: a ferret is done, a spend is read (minutes), or the day has turned. */
type MoneyWhen = 'done' | 'soon' | 'midnight';
const NEXT_BY_HAND = {
  done: 'when one of them is done',
  soon: 'in a few minutes',
  midnight: 'after midnight',
} as const satisfies Record<MoneyWhen, string>;
const NEXT_KEPT = {
  done: 'It goes on by itself when one of them is done.',
  soon: 'We check again by ourselves.',
  midnight: 'This task can start new ferrets again after midnight.',
} as const satisfies Record<MoneyWhen, string>;
/** What follows a refusal, by who reads it; empty where the card says it with its own buttons. */
export const moneyNextWords = (next: MoneyNext, when: MoneyWhen): string => {
  if (next === 'card')
    return when === 'done' ? 'When they are done, press Go on here.' : when === 'soon' ? '' : NEXT_KEPT[when];
  if (next === 'lead') return NEXT_KEPT[when];
  return `Nothing was started. Start ${next === 'rounds' ? 'the rounds' : 'it'} again ${NEXT_BY_HAND[when]}.`;
};

/** Too little is left, or the limit is reached, and a start by hand is over: nothing passes, so what to do is said. */
export const moneyFinalByHandWords = (next: MoneyNext | undefined, scope: Scope): string => {
  if (next !== 'ferret' && next !== 'rounds') return '';
  const what = next === 'rounds' ? 'the rounds' : 'it';
  return scope === 'run'
    ? ` Nothing was started. Raise the limit or approve a spec with a higher amount, then start ${what} again.`
    : ` Nothing was started. Start ${what} again after midnight, or raise the limit.`;
};

/**
 * A stop made BEFORE the limit was reached: the next ferret's reserve no longer fits, nobody is working, and no figure can change.
 * The words say what is true: how much was used, how much is left, and that the rest is too little to start the next ferret.
 */
export function moneyNearSentence(scope: Scope, usedUsd: number, limitUsd: number): string {
  return `${usedLine(scope, usedUsd, limitUsd)} The $${Math.max(0, limitUsd - usedUsd).toFixed(2)} left is too little to start the next ferret.`;
}

/**
 * Below the limit, with room for one more ferret, but the rest is set aside for ferrets that have already started: those of OTHER runs
 * (own = false) or those of this task (own = true). `next` says what happens next, by who reads it.
 */
export function moneyKeptSentence(
  scope: Scope,
  usedUsd: number,
  limitUsd: number,
  options: { readonly own?: boolean; readonly next?: MoneyNext } = {},
): string {
  const rest =
    options.own === true
      ? "The rest is set aside for this task's ferrets that have already started."
      : 'The rest is set aside for ferrets that have already started.';
  const next = options.next === undefined ? '' : ` ${moneyNextWords(options.next, 'done')}`;
  return `${usedLine(scope, usedUsd, limitUsd)} ${rest}${next}`;
}

/**
 * Below the limit, with room for one more ferret, but the last costs of ferrets that LEFT could not be read: each keeps its reserve until the
 * day turns, so nothing passes by itself. Said only when closed ferrets (not living ones) are what fills the rest.
 */
export function moneyClosedKeptSentence(scope: Scope, usedUsd: number, limitUsd: number, closed: number): string {
  return `${usedLine(scope, usedUsd, limitUsd)} The rest is set aside, because the last costs of ${String(closed)} ferret${closed === 1 ? '' : 's'} could not be read.`;
}

/** The words of a stop that holds a measured amount: the reached limit, or (used below it) the near one or the one that is set aside. */
export function moneyStopSentence(
  scope: Scope,
  usedUsd: number,
  limitUsd: number,
  setBy?: string,
  /** The door's own word that ONE reserve still fits: then only money set aside for ferrets that started fills the limit. */
  passes?: boolean,
  /** How many ferrets LEFT with a partial figure inside this limit: their reserve cannot go before the day turns (one builder of the words for item, page and card). */
  closed?: number,
): string {
  if (usedUsd >= limitUsd) return moneyLimitSentence(scope, usedUsd, limitUsd, setBy);
  if (closed !== undefined && closed > 0 && passes !== true && reservesFit(usedUsd, limitUsd))
    return moneyClosedKeptSentence(scope, usedUsd, limitUsd, closed);
  if (passes === true) return moneyKeptSentence(scope, usedUsd, limitUsd, { next: 'card' });
  // Not passing: either not even one reserve fits ("too little"), or one fits and this task's own ferrets fill the rest.
  return reservesFit(usedUsd, limitUsd)
    ? moneyKeptSentence(scope, usedUsd, limitUsd, { own: true, next: 'card' })
    : moneyNearSentence(scope, usedUsd, limitUsd);
}

/** The lead has ended: a message from Loops never starts a stopped ferret, so only a person writing to it does. Said before and after the press. */
export const moneyLeadEndedSentence = (name: string): string =>
  `${name} led this task and has ended. Send ${name} a message: that starts it again.`;

/** The price list is why a figure is old or missing: say that, so the way on (Usage's price list) is the right one. */
export const moneyPriceListSentence = (names: readonly string[]): string =>
  `The price list could not be read, so we cannot say what ${nameList(names)} ${names.length > 1 ? 'have' : 'has'} spent.`;
/**
 * A SETTLED floor: a ferret went on in a new conversation, so what it spent before is not counted and never will be. It does not pass by
 * itself and asking again changes nothing: the words say that, and the stop (or the closing of its membership) is the way on.
 */
export const moneySettledHoldSentence = (names: readonly string[]): string =>
  `${nameList(names)} went on in a new conversation, so we cannot say exactly what ${names.length > 1 ? 'they' : 'it'} spent. No new ferret may start.`;
export const moneySettledStopSentence = (names: readonly string[]): string =>
  `Stopped: ${nameList(names)} went on in a new conversation, so we cannot say exactly what ${names.length > 1 ? 'they' : 'it'} spent.`;
/** The item on the agenda for the same stop: nothing in Usage helps, the task has the way on. */
export const MONEY_SETTLED_ITEM = 'Go on is possible about 5 minutes after the stop, on the task.';
/** On the task, while the stopped member's last costs are not counted yet: nothing to press, and the button comes by itself. */
export const MONEY_SETTLED_WAIT = 'Go on is possible in about 5 minutes, when its last costs are counted.';
export const moneyPriceListStopSentence = (names: readonly string[]): string =>
  `Stopped: the price list could not be read, so we cannot say what ${nameList(names)} ${names.length > 1 ? 'have' : 'has'} spent.`;

/** The settings file of the loop limits cannot be read and no earlier good version is kept: the amounts are UNKNOWN, never the usual ones. */
export const moneySettingsWaitSentence = (file: string): string =>
  `The settings for the loop limits cannot be read (${file}), so no new ferret may start. Repair the file; it goes on by itself.`;
export const moneySettingsStopSentence = (file: string): string =>
  `Stopped: the settings for the loop limits could not be read for five minutes (${file}). Repair the file, then press Go on.`;
/** The card's words: the way on is Go on, here (a run that stopped does not start by itself when the file reads well). */
export const moneySettingsCardSentence = (file: string): string =>
  `The settings for the loop limits cannot be read (${file}). Repair the file, then press Go on here.`;
export const SETTINGS_ITEM_TITLE = 'Loops wait: the limits settings cannot be read';
export const settingsItemContext = (file: string): string =>
  `${file} cannot be read and no earlier good version is kept, so the limits of the loops are not known. No new loop, seat or helper starts, and a run that is going on stops after five minutes. Repair the file (the app shows the line in Settings › Files); the item closes by itself when it reads well again.`;
/**
 * A member started agents inside its own harness: what they spent is not in any transcript Ferretry reads. The way on is named: take
 * the ferret out of the run, or press Go on.
 */
export const moneyInnerAgentsStopSentence = (names: readonly string[]): string =>
  `Stopped: ${nameList(names)} started agents of ${names.length > 1 ? 'their' : 'its'} own, and we cannot see what they spent. Take ${names.length > 1 ? 'them' : 'it'} out of this run, then press Go on.`;
export const moneyInnerAgentsSentence = (names: readonly string[]): string =>
  `${nameList(names)} started agents of ${names.length > 1 ? 'their' : 'its'} own, and we cannot see what they spent. No new ferret may start until that is settled.`;
/** The files that would show such agents cannot be read: nobody knows whether there are any. It may heal, so only the stop says what to do. */
const agentsUnread = (names: readonly string[]): string =>
  `could not read whether ${nameList(names)} started agents of ${names.length > 1 ? 'their' : 'its'} own.`;
export const moneyAgentsUnreadSentence = (names: readonly string[]): string => `We ${agentsUnread(names)}`;
export const moneyAgentsUnreadStopSentence = (names: readonly string[]): string =>
  `Stopped: we ${agentsUnread(names)} Take ${names.length > 1 ? 'them' : 'it'} out of this run, then press Go on.`;

export const MONEY_RAISE_LIMIT = 'Or ask a ferret to raise the limit: you confirm it here in the app.';

/** Midnight is the device's (or the supplied Usage zone's); another day boundary names its local day and time. */
export function moneyDayRecovery(at: number, timeZone?: string): string {
  const options = timeZone === undefined ? {} : { timeZone };
  const parts = new Intl.DateTimeFormat('en-US', {
    ...options,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const midnight =
    parts.find(part => part.type === 'hour')?.value === '00' &&
    parts.find(part => part.type === 'minute')?.value === '00';
  const turn = midnight
    ? 'midnight'
    : new Intl.DateTimeFormat(undefined, { ...options, weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(
        at,
      );
  return `The day starts again at ${turn}. Then press Go on here. ${MONEY_RAISE_LIMIT}`;
}

export function moneyScopeLabel(
  scope: 'run' | 'task-day' | 'project-day' | 'machine-day' | 'unknown',
  setBy?: string,
): string {
  if (setBy === 'spec') return 'The spec sets this limit.';
  if (scope === 'unknown') return 'Spend could not be read.';
  const owner =
    scope === 'run'
      ? 'one run'
      : scope === 'task-day'
        ? 'this task'
        : scope === 'project-day'
          ? 'this project'
          : 'all loops on this computer';
  return `The limit for ${owner}${scope === 'run' ? '' : ' a day'}.`;
}
