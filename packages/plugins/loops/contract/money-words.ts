/** The same measured amount and limit in a stop, its item, the card and a refused start. */
export { MONEY_CHANGE_USUAL } from '@ferretry/plugin-board/contract';
import { nameList, spendNotReadWords, spendStopWords } from './ferret-words.ts';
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
          : 'all loops on this machine';
  if (scope !== 'run') {
    const subject =
      scope === 'task-day' ? 'This task' : scope === 'project-day' ? 'This project' : 'All loops on this machine';
    return `${subject} used ${used} today. ${scope === 'machine-day' ? 'Their' : 'Its'} limit is ${limit} a day.`;
  }
  return `Used ${used}. The limit for ${owner} is ${limit}${scope === 'run' ? '' : ' a day'}.`;
}

/** What one ferret may still spend: a reserve is kept for each ferret that has started (a tenth of the limit, at most $1.11). */
export const MONEY_RESERVE_USD = 1.11;
export const reserveFor = (limitUsd: number): number => Math.min(MONEY_RESERVE_USD, limitUsd / 10);

type Scope = 'run' | 'task-day' | 'project-day' | 'machine-day';
const subjectOf = (scope: Exclude<Scope, 'run'>): string =>
  scope === 'task-day' ? 'This task' : scope === 'project-day' ? 'This project' : 'All loops on this computer';
/** "Used $2.80 of $3.00." for one run; "This project used $8.10 of $10.00 today." for a day. */
const usedLine = (scope: Scope, usedUsd: number, limitUsd: number): string =>
  scope === 'run'
    ? `Used $${usedUsd.toFixed(2)} of $${limitUsd.toFixed(2)}.`
    : `${subjectOf(scope)} used $${usedUsd.toFixed(2)} of $${limitUsd.toFixed(2)} today.`;

/** What follows a "set aside" sentence: on the card of a STOPPED task, and to a lead whose start only WAITS. */
export const MONEY_NEXT_ON_CARD = 'When they are done, press Go on here.';
export const MONEY_NEXT_TO_LEAD = 'It goes on by itself when one of them is done.';

/**
 * A stop made BEFORE the limit was reached: the next ferret's reserve no longer fits, nobody is working, and no figure can change.
 * The words say what is true: how much was used, how much is left, and that the rest is too little to start the next ferret.
 */
export function moneyNearSentence(scope: Scope, usedUsd: number, limitUsd: number): string {
  return `${usedLine(scope, usedUsd, limitUsd)} The $${Math.max(0, limitUsd - usedUsd).toFixed(2)} left is too little to start the next ferret.`;
}

/**
 * Below the limit, with room for one more ferret, but the rest is set aside for ferrets that have already started: those of OTHER runs
 * (own = false) or those of this task (own = true). `next` says what happens next: on the card of a stopped task, or to a waiting lead.
 */
export function moneyKeptSentence(
  scope: Scope,
  usedUsd: number,
  limitUsd: number,
  options: { readonly own?: boolean; readonly next?: 'card' | 'lead' } = {},
): string {
  const rest =
    options.own === true
      ? "The rest is set aside for this task's ferrets that have already started."
      : 'The rest is set aside for ferrets that have already started.';
  const next =
    options.next === undefined ? '' : ` ${options.next === 'card' ? MONEY_NEXT_ON_CARD : MONEY_NEXT_TO_LEAD}`;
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
  if (closed !== undefined && closed > 0 && passes !== true && limitUsd - usedUsd >= reserveFor(limitUsd))
    return moneyClosedKeptSentence(scope, usedUsd, limitUsd, closed);
  if (passes === true) return moneyKeptSentence(scope, usedUsd, limitUsd, { next: 'card' });
  // Not passing: either not even one reserve fits ("too little"), or one fits and this task's own ferrets fill the rest.
  return limitUsd - usedUsd >= reserveFor(limitUsd)
    ? moneyKeptSentence(scope, usedUsd, limitUsd, { own: true, next: 'card' })
    : moneyNearSentence(scope, usedUsd, limitUsd);
}

/** The lead has ended: a message from Loops never starts a stopped ferret, so only a person writing to it does. Said before and after the press. */
export const moneyLeadEndedSentence = (name: string): string =>
  `${name} led this task and has ended. Send ${name} a message: that starts it again.`;

/** A figure of a running ferret is OLD (not read for 75 seconds): it still counts as a floor, but what it spent now is not known. */
export const moneyOldSpendSentence = spendNotReadWords;
export const moneyOldSpendStopSentence = spendStopWords;
/** The price list is why the figure is old: say that, so the way on (Usage's price list) is the right one. */
export const moneyPriceListStopSentence = (names: readonly string[]): string =>
  `Stopped: the price list could not be read, so we cannot say what ${nameList(names)} ${names.length > 1 ? 'have' : 'has'} spent.`;

/** The settings file of the loop limits cannot be read and no earlier good version is kept: the amounts are UNKNOWN, never the usual ones. */
export const moneySettingsWaitSentence = (file: string): string =>
  `The settings for the loop limits cannot be read (${file}), so no new ferret may start. Repair the file; it goes on by itself.`;
export const moneySettingsStopSentence = (file: string): string =>
  `Stopped: the settings for the loop limits could not be read for five minutes (${file}). Repair the file, then press Go on.`;
export const SETTINGS_ITEM_TITLE = 'Loops wait: the settings for their limits cannot be read';
export const settingsItemContext = (file: string): string =>
  `${file} cannot be read and no earlier good version is kept, so the limits of the loops are not known. No new loop, seat or helper starts, and a run that is going on stops after five minutes. Repair the file (the app shows the line in Settings › Files); the item closes by itself when it reads well again.`;
/**
 * A member started agents inside its own harness: what they spent is not in any transcript Ferretry reads. The way on is named: take
 * the ferret out of the run, or press Go on.
 */
export const moneyInnerAgentsStopSentence = (names: readonly string[]): string =>
  `Stopped: ${nameList(names)} started agents of its own, and we cannot see what they spent. Take ${names.length > 1 ? 'them' : 'it'} out of the run, or press Go on.`;
export const moneyInnerAgentsSentence = (names: readonly string[]): string =>
  `${nameList(names)} started agents of its own, and we cannot see what they spent. No new ferret may start until that is settled.`;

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
          : 'all loops on this machine';
  return `The limit for ${owner}${scope === 'run' ? '' : ' a day'}.`;
}
