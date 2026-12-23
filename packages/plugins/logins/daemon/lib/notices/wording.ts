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

const ferrets = (count: number): string => `${count} ${count === 1 ? 'ferret' : 'ferrets'}`;

/** "claude-4 needs signing in again": the name takes at most 27 characters, so the whole title is at most 50. */
export function endedSubject(row: Pick<LoginNoticeRow, 'id' | 'label'>): string {
  return `${name(row, 27)} needs signing in again`;
}

/** The first line: what to do, and how many ferrets wait for it. */
export function endedWhy(row: Pick<LoginNoticeRow, 'waiting'>): string {
  const head = 'Sign it in again in Settings › Logins.';
  return row.waiting !== undefined && row.waiting > 0
    ? `${head} ${ferrets(row.waiting)} ${row.waiting === 1 ? 'is' : 'are'} waiting for it.`
    : head;
}

/** The details, one point per line: why it ended, and what happens to the ferrets waiting. */
export function endedContext(row: Pick<LoginNoticeRow, 'id' | 'label'>, reason: LoginEndedReason): string {
  return [whole(row), REASON[reason], 'Ferrets waiting for it carry on by themselves once it works again.'].join('\n');
}

export const ENDED_HOW_TO_RESOLVE =
  'Sign it in again from Settings › Logins. Ferrets waiting for it carry on by themselves.';

/** What the item says as it closes: "claude-4 is signed in again", with how many ferrets carry on. */
export function restoredWords(row: Pick<LoginNoticeRow, 'id' | 'label'>, resumed: number | undefined): LoginWords {
  return {
    subject: `${name(row, 28)} is signed in again`,
    why:
      resumed !== undefined && resumed > 0
        ? `Nothing to do. ${ferrets(resumed)} ${resumed === 1 ? 'carries' : 'carry'} on.`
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
