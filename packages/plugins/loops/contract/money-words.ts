/** The same measured amount and limit in a stop, its item, the card and a refused start. */
export { MONEY_CHANGE_USUAL } from '@ferretry/plugin-board/contract';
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

const moneyNearWho = (scope: 'task-day' | 'project-day' | 'machine-day'): string =>
  scope === 'task-day'
    ? 'Today this task'
    : scope === 'project-day'
      ? 'Today this project'
      : 'Today all loops on this machine';

/**
 * A stop made BEFORE the limit was reached: the next ferret's reserve no longer fits, nobody is working, and no figure can change.
 * The words say what is true: how much was used, and that what is left is too little to start the next ferret.
 */
export function moneyNearSentence(
  scope: 'run' | 'task-day' | 'project-day' | 'machine-day',
  usedUsd: number,
  limitUsd: number,
): string {
  return `${scope === 'run' ? 'Used' : `${moneyNearWho(scope)} used`} $${usedUsd.toFixed(2)} of $${limitUsd.toFixed(2)}. Too little is left to start the next ferret.`;
}

/** The words of a stop that holds a measured amount: the reached limit, or (used below it) the near one. */
export function moneyStopSentence(
  scope: 'run' | 'task-day' | 'project-day' | 'machine-day',
  usedUsd: number,
  limitUsd: number,
  setBy?: string,
  /** The door's own word that ONE reserve still fits: then only money kept for other ferrets fills the limit, and "too little" would be untrue. */
  passes?: boolean,
): string {
  if (usedUsd >= limitUsd) return moneyLimitSentence(scope, usedUsd, limitUsd, setBy);
  return passes === true ? moneyKeptSentence(scope, usedUsd, limitUsd) : moneyNearSentence(scope, usedUsd, limitUsd);
}

/** A stop made while only this run's OWN open members fill the limit (one reserve would still fit): it never says "too little". */
export function moneyOwnKeptSentence(
  scope: 'run' | 'task-day' | 'project-day' | 'machine-day',
  usedUsd: number,
  limitUsd: number,
): string {
  return `${scope === 'run' ? 'Used' : `${moneyNearWho(scope)} used`} $${usedUsd.toFixed(2)} of $${limitUsd.toFixed(2)}. The rest is kept for ferrets of this run that are still open.`;
}

/** Below the limit, with room for one more ferret, but money kept for other ferrets' late spend fills it: that is all it says. */
export function moneyKeptSentence(
  scope: 'run' | 'task-day' | 'project-day' | 'machine-day',
  usedUsd: number,
  limitUsd: number,
): string {
  return `${scope === 'run' ? 'Used' : `${moneyNearWho(scope)} used`} $${usedUsd.toFixed(2)} of $${limitUsd.toFixed(2)}. The rest is kept for other ferrets that may still spend.`;
}

/** The lead has ended: a message from Loops never starts a stopped ferret, so only a person writing to it does. Said before and after the press. */
export const moneyLeadEndedSentence = (name: string): string =>
  `The lead ${name} has ended. Write to it: your message starts it again.`;

const nameList = (names: readonly string[]): string =>
  names.length <= 1
    ? (names[0] ?? 'a ferret')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? 'a ferret'}`;
const hasSpent = (names: readonly string[]): string => `${names.length > 1 ? 'have' : 'has'} spent`;
/** A figure of a running ferret is OLD (not read for 75 seconds): it still counts as a floor, but what it spent now is not known. */
export const moneyOldSpendSentence = (names: readonly string[]): string =>
  `We do not know yet what ${nameList(names)} ${hasSpent(names)}. We check again by ourselves.`;
export const moneyOldSpendStopSentence = (names: readonly string[]): string =>
  `Stopped: for five minutes we could not find out what ${nameList(names)} ${hasSpent(names)}.`;
/** The price list is why the figure is old: say that, so the way on (Usage's price list) is the right one. */
export const moneyPriceListStopSentence = (names: readonly string[]): string =>
  `Stopped: the price list could not be read, so we cannot say what ${nameList(names)} ${hasSpent(names)}.`;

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
