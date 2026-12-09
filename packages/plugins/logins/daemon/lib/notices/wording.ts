import type { LoginEndedReason } from '../../../contract/index.ts';
import type { LoginNoticeRow } from './types.ts';

const name = (row: Pick<LoginNoticeRow, 'id' | 'label'>): string => row.label ?? row.id;

const WHY: Readonly<Record<LoginEndedReason, string>> = {
  time_limit:
    "The provider's own time limit on this sign-in ran out. It cannot be renewed; it has to be signed in again.",
  refresh_expired: 'The provider no longer renews this sign-in. It has to be signed in again.',
  revoked: 'The provider revoked this sign-in. It has to be signed in again.',
  rejected: 'The provider refused this sign-in. It has to be signed in again.',
};

const ferrets = (count: number): string => `${count} ${count === 1 ? 'ferret' : 'ferrets'}`;

/** "claude-4 needs signing in again · 2 ferrets waiting". */
export function endedSubject(row: Pick<LoginNoticeRow, 'id' | 'label' | 'waiting'>): string {
  const head = `${name(row)} needs signing in again`;
  return row.waiting !== undefined && row.waiting > 0 ? `${head} · ${ferrets(row.waiting)} waiting` : head;
}

export function endedWhy(reason: LoginEndedReason): string {
  return WHY[reason];
}

export const ENDED_HOW_TO_RESOLVE =
  'Sign it in again from Settings › Sign-ins. Ferrets parked on it resume on their own.';

/** What the item says as it closes: "claude-4 is signed in again · 2 ferrets resumed". */
export function restoredSubject(row: Pick<LoginNoticeRow, 'id' | 'label'>, resumed: number | undefined): string {
  const head = `${name(row)} is signed in again`;
  return resumed !== undefined && resumed > 0 ? `${head} · ${ferrets(resumed)} resumed` : head;
}

/** A date for the owner, always Pacific time. */
function pacificDate(ms: number): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(ms));
}

export function subscriptionReminder(row: Pick<LoginNoticeRow, 'id' | 'label'>, endMs: number) {
  return {
    subject: `${name(row)}'s sign-in is expected to end around ${pacificDate(endMs)}`,
    why: 'A Claude subscription sign-in lasts about four weeks and cannot be renewed; signing in again before then keeps ferrets from being interrupted.',
  };
}

export function tokenReminder(row: Pick<LoginNoticeRow, 'id' | 'label'>, endMs: number) {
  return {
    subject: `${name(row)}'s 1-year token expires around ${pacificDate(endMs)}`,
    why: 'A 1-year token cannot be renewed; make a new one before it expires so ferrets on this login are not interrupted.',
  };
}
