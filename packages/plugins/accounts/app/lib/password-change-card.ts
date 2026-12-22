/**
 * THE PASSWORD-CHANGE CARD AND THE PENDING STATE, as pure decisions (W4-1b, https://ferretry-secrets.pages.dev/accounts/ "Generator and
 * change password"). Which ferret asked to change which account's password on which site, what the one yes does, and what a
 * change that did not finish looks like on the account. Nothing here reads a daemon or draws a thing, and nothing here can know a
 * password: the card and the account carry names and times only.
 *
 * Every word is a fact the daemon told this app (the card's account, host and asker), never the ask's text: agenda text is every
 * ferret's to read, and a ferret may not choose what the owner reads before a yes.
 */
import type {
  AccountSummary,
  PasswordChangeAnswer,
  PasswordChangeCard,
  PendingChangeSummary,
} from '../../contract/routes/index.ts';
import type { RequestFacts } from './sign-in-request.ts';

export const CHANGE_REQUEST_TITLE = 'Change a password';
export const CHANGE_YES = 'Change it';
export const CHANGE_NO = 'Not now';

/** The header every card opens with: who asked, the account, the site. */
export const changeFacts = (card: PasswordChangeCard, askerName: string): RequestFacts => ({
  ferret: card.askedBy.kind === 'ferret' ? askerName : 'You',
  account: card.account.label,
  site: card.host,
});

/** The sentence over the buttons: what happens on a yes, in order, and what is kept if it goes wrong. */
export const changeLead = (card: PasswordChangeCard, askerName: string): string =>
  `${card.askedBy.kind === 'ferret' ? askerName : 'You'} asked to change the password of ${card.account.label} on ${card.host}.`;

export const CHANGE_STEPS =
  'On a yes, your machine opens the site’s change page in its own window, types the old password and a new one it makes, then signs in with the new one in a fresh window. The old password stays the current one until that sign-in works. You never see either.';

/** What an answer means, in the owner's words; `done` is whether the card is finished with. */
export function changeOutcome(
  answer: PasswordChangeAnswer,
  yes: boolean,
): { readonly words: string; readonly done: boolean } {
  if (answer.kind === 'no-request') return { words: 'This request has ended.', done: true };
  return yes
    ? { words: 'Changing it now. The account shows the result.', done: true }
    : { words: 'Not changed. Nothing was typed.', done: true };
}

export const PENDING_TITLE = 'Password change';
export const PENDING_UNFINISHED = 'A change did not finish — check the site.';
export const PENDING_RUNNING = 'Changing the password now…';
export const PENDING_NOTE =
  'The old password is still the current one and every sign-in uses it. The new one is saved as pending and was never shown to you.';
export const PROMOTE_WARN =
  'Only make the new password current after you checked that the site takes it. The old one goes to history.';
export const PROMOTE_LABEL = 'Make it current';
export const DISCARD_LABEL = 'Forget it';
export const CHANGE_URL_LABEL = 'Where this site changes a password (optional)';
export const CHANGE_URL_NOTE =
  'Only needed when the site does not publish /.well-known/change-password. It must be an https page on the account’s own site.';

/** `Started 3:05 PM on github.com`: when the pending change began and where. */
export const pendingWords = (pending: PendingChangeSummary, time: (instant: string) => string): string =>
  `Started ${time(pending.startedAt)} on ${pending.host}.`;

/** Whether the change screen is worth showing: a pending change, or a site that could take one. */
export const showsChange = (account: Pick<AccountSummary, 'fields' | 'pendingChange'>): boolean =>
  account.fields.password || account.pendingChange !== undefined;
