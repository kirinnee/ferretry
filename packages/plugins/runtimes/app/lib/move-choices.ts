/**
 * THE LOGIN LIST OF THE MOVE PAGE, in the words of the login cards: which login the page opens on, the order of the list, the one
 * second line of each row and the one line under the box. Pure: the clock is handed in. New ferret draws cards and does not use this.
 *
 * NOT KNOWN IS NOT MUCH ROOM. The login chosen for a person is only one that is ready (it can start, nobody has to sign in, its
 * limit is not spent, or has refilled since) AND whose reading says what is left. A login with no number, one that needs a person, one that cannot start
 * and the ferret's own login are never chosen for them; when none is ready nothing is chosen and the page says so.
 */

import { modelWords } from '../../contract/index.ts';
import type { AccountPickerOption } from './daemon-picker-model.ts';
import { leftRank } from './login-left.ts';
import { cardWords, limitHolds } from './runtime-tile-model.ts';

/** What the page says when no other login can take the ferret: each one cannot start, needs a person or is spent. */
export const NO_OTHER_READY = 'No other login is ready to take it.';
/** What the page says when some login could take it but nothing says which has room (Usage off, a failed or a missing reading). */
export const NOT_KNOWN_YET = 'Choose a login. What is left on them is not known yet.';
/** What the page says when a login has room and the box is empty: the person has to choose. */
const CHOOSE_A_LOGIN = 'Choose a login.';

const needsPerson = (option: AccountPickerOption, now: number): boolean =>
  cardWords(option, now, false).problem !== undefined;

/** Whether a login can be chosen FOR a person: ready, signed in, not spent, and with a reading that says what is left. */
const readyWithNumber = (option: AccountPickerOption, now: number): boolean =>
  option.available &&
  !needsPerson(option, now) &&
  !limitHolds(option, now) &&
  option.quota?.authOk !== false &&
  leftRank(option.quota, now) >= 0;

/** The ready login with the most room, other than the ferret's own; `undefined` when none is ready. */
export const bestOtherLogin = (
  options: readonly AccountPickerOption[],
  current: string,
  now: number,
): AccountPickerOption | undefined =>
  options
    .filter(option => option.wrapper !== current && readyWithNumber(option, now))
    .toSorted((left, right) => leftRank(right.quota, now) - leftRank(left.quota, now))[0];

/**
 * The one line under an EMPTY box. "None is ready" is said only when it is true: every other login cannot start, needs a person or is
 * spent. A login that could start but has no reading is not "not ready": the line then says what is not known.
 */
export const emptyBoxLine = (options: readonly AccountPickerOption[], current: string, now: number): string => {
  if (bestOtherLogin(options, current, now) !== undefined) return CHOOSE_A_LOGIN;
  const others = options.filter(option => option.wrapper !== current);
  const couldStart = (option: AccountPickerOption): boolean =>
    option.available && !needsPerson(option, now) && !limitHolds(option, now);
  return others.some(couldStart) ? NOT_KNOWN_YET : NO_OTHER_READY;
};

/**
 * The list in the order a person reads it: the logins that are ready, the one with the most room first (a tie keeps the daemon's
 * own order), then the ones that wait for a person (a sign-in), then the ones that cannot start, and the ferret's own login last.
 */
export const moveListOrder = (
  options: readonly AccountPickerOption[],
  current: string,
  now: number,
): readonly AccountPickerOption[] => {
  const others = options.filter(option => option.wrapper !== current);
  const byRoom = (list: readonly AccountPickerOption[]) =>
    list.toSorted((left, right) => leftRank(right.quota, now) - leftRank(left.quota, now));
  const ready = (option: AccountPickerOption): boolean => option.available && !needsPerson(option, now);
  return [
    ...byRoom(others.filter(ready)),
    ...others.filter(option => option.available && !ready(option)),
    ...others.filter(option => !option.available),
    ...options.filter(option => option.wrapper === current),
  ];
};

/** What is left of a login, in the card's words: "87% left · refills Sat", or what a person has to do ("Needs sign-in"). */
export const leftLine = (option: AccountPickerOption, now: number): string => {
  const words = cardWords(option, now, false);
  const tail = words.problem ?? words.refill;
  return tail === undefined ? words.leftWords : `${words.leftWords} · ${tail}`;
};

/**
 * The ONE second line of a row: the model, what is left, and "needs sign-in" only where it does; a login that cannot start says why
 * in the daemon's words; the ferret's own login says "now" first. "Not read yet" is said as it is, never as a number.
 */
export const moveRowHint = (option: AccountPickerOption, current: string, now: number): string => {
  const words = cardWords(option, now, false);
  const model = option.defaultModel === null ? undefined : modelWords(option.defaultModel, option.models);
  const left = words.leftWords === '' ? undefined : words.leftWords;
  const parts = [
    option.wrapper === current ? 'now' : undefined,
    model,
    left,
    words.age,
    words.problem === undefined ? undefined : words.problem.toLowerCase(),
    option.available ? undefined : (option.unavailableReason ?? 'it cannot start'),
  ];
  return parts.filter((part): part is string => part !== undefined && part !== '').join(' · ');
};
