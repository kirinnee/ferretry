import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import { zonedWords } from '@ferretry/std';
import type { LoginEndedReason } from '../../../contract/index.ts';
import type { LoginNoticeRow } from './types.ts';

/** The owner's zone for a day and time in these words: what every notice here already used. */
const ZONE = 'America/Los_Angeles';

/** The whole name, as the first line of the details: two logins whose names differ only at the end stay apart. */
const whole = (row: Pick<LoginNoticeRow, 'id' | 'label'>): string => `Sign-in: ${row.label ?? row.id}`;

/** A login's name as a title holds it: cut at a word, so the title itself is never cut. */
const name = (row: Pick<LoginNoticeRow, 'id' | 'label'>, room: number): string => clipAtWord(row.label ?? row.id, room);

/** What a notice says: its title, the first line of its reason, and one short point per line for the details. */
export interface LoginWords {
  readonly subject: string;
  readonly why: string;
  readonly context?: string;
}

/** The reason a sign-in ended, as one short point for the details. */
const REASON: Readonly<Record<LoginEndedReason, string>> = {
  time_limit: "The provider's time limit on this sign-in ran out. It cannot be renewed.",
  refresh_expired: 'The provider no longer renews this sign-in.',
  revoked: 'The provider revoked this sign-in.',
  rejected: 'The provider refused this sign-in.',
};

/** The login kept in the person's own terminal is signed in again in that terminal: Ferretry holds no sign-in button for it. */
const TERMINAL_SIGN_IN = 'Sign in again in your terminal: run claude there and sign in.';

const ferrets = (count: number): string => `${count} ${count === 1 ? 'ferret' : 'ferrets'}`;

/** "claude-4 needs signing in again": the name takes at most 27 characters, so the whole title is at most 50. */
export function endedSubject(row: Pick<LoginNoticeRow, 'id' | 'label'>): string {
  return `${name(row, 27)} needs signing in again`;
}

/**
 * The agenda item's own title: "Sign in claude-4 again" says the one thing to do (the notice says what happened). The name takes at most
 * 27 characters, so the whole title is at most 41. The sweep finds the item by its key, never by this title, so an item made under the old
 * title ("claude-4 needs signing in again") is still found and closed.
 */
export function endedAgendaTitle(row: Pick<LoginNoticeRow, 'id' | 'label'>): string {
  return `Sign in ${name(row, 27)} again`;
}

/** The first line: what to do, and how many ferrets wait for it. */
export function endedWhy(row: Pick<LoginNoticeRow, 'waiting' | 'terminal'>): string {
  const head = row.terminal === true ? TERMINAL_SIGN_IN : 'Sign it in again in Settings › Logins.';
  return row.waiting !== undefined && row.waiting > 0
    ? `${head} ${ferrets(row.waiting)} ${row.waiting === 1 ? 'is' : 'are'} waiting for it.`
    : head;
}

/**
 * What the ferrets waiting for a login need after it works again: nothing starts them, the person does, from their chat. A
 * stopped one goes on with the button only (its message box is shut); a running one with either, and may show no button.
 */
const GO_ON = 'Then open the chat of each ferret waiting for it and press Go on, or send it a message.';

/** The details, one point per line: why it ended, and what the ferrets waiting need. */
export function endedContext(row: Pick<LoginNoticeRow, 'id' | 'label' | 'terminal'>, reason: LoginEndedReason): string {
  return [whole(row), REASON[reason], ...(row.terminal === true ? [TERMINAL_SIGN_IN] : []), GO_ON].join('\n');
}

export const ENDED_HOW_TO_RESOLVE = `Sign it in again from Settings › Logins, or from a chat that waits for it. ${GO_ON}`;

/** How to resolve an ended login: the one in the person's terminal is signed in there; every other one as before. */
export const endedHowTo = (row: Pick<LoginNoticeRow, 'terminal'>): string =>
  row.terminal === true
    ? `${TERMINAL_SIGN_IN} Ferretry sees it work again and closes this by itself. ${GO_ON}`
    : ENDED_HOW_TO_RESOLVE;

/** What the item says as it closes: "claude-4 is signed in again", with how many ferrets were waiting and wait for a word. */
export function restoredWords(row: Pick<LoginNoticeRow, 'id' | 'label'>, waited: number | undefined): LoginWords {
  return {
    subject: `${name(row, 28)} is signed in again`,
    why:
      waited !== undefined && waited > 0
        ? `${ferrets(waited)} waited for it. Open ${waited === 1 ? 'its chat' : 'their chats'} and press Go on, or send a message.`
        : 'Nothing to do. It works again.',
    context: whole(row),
  };
}

/** A sign-in that is expected to end soon, as a notice: name, when, and what keeps ferrets from being interrupted. */
export function subscriptionReminder(row: Pick<LoginNoticeRow, 'id' | 'label'>, endMs: number): LoginWords {
  return {
    subject: `${name(row, 30)}'s sign-in ends soon`,
    why: `Sign it in again before ${zonedWords(endMs, ZONE, true)} so ferrets are not interrupted.`,
    context: [
      whole(row),
      'A Claude subscription sign-in lasts about four weeks and cannot be renewed.',
      'Sign it in again in Settings › Logins.',
    ].join('\n'),
  };
}

export function tokenReminder(row: Pick<LoginNoticeRow, 'id' | 'label'>, endMs: number): LoginWords {
  return {
    subject: `${name(row, 30)}'s token ends soon`,
    why: `Make a new token before ${zonedWords(endMs, ZONE, true)} so ferrets are not interrupted.`,
    context: [
      whole(row),
      'A 1-year token cannot be renewed.',
      'Sign it in again in Settings › Logins to make a new one.',
    ].join('\n'),
  };
}
