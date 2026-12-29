/**
 * THE JUST-IN-TIME GRANT CARD OF THE REQUESTS MODAL, as pure decisions (W1-9, owner ruling 17 Dec): which ferret wants
 * which accounts, on which site and profile; the chain root first; what a yes covers; what the buttons say at each
 * strength; and what each answer means to the owner. Nothing here reads a daemon or draws a thing.
 *
 * Every word is a fact the daemon told this app (the card's steps, their accounts and places), never the ask's text:
 * agenda text is every ferret's to read, and a ferret may not choose what the owner reads before a yes.
 */
import type { SignInGrantAnswer, SignInGrantCard, SignInGrantStep } from '../../contract/routes/index.ts';
import { placeWords } from '../../contract/routes/index.ts';
import type { RequestFacts } from './sign-in-request.ts';

export const GRANT_REQUEST_TITLE = 'Sign-in request';
export const GRANT_YES = 'Allow the sign-in';
export const GRANT_NO = 'No';
/** What a yes lasts, said as the daemon keeps it (docs/input-requests.md: until the ferret stops, 8 hours at most). */
const GRANT_LASTS = 'until it stops, or 8 hours at most';

/** `on a.example` reads as `a.example`; a terminal reads as the program at the host. */
const placeOf = (step: SignInGrantStep): string => placeWords(step.place).replace(/^(?:on|for) /u, '');

/** The words a step is listed under: the account (by its label) and where it signs in. */
export const stepWords = (step: SignInGrantStep): { readonly who: string; readonly where: string } => ({
  who: step.account.label,
  where: placeOf(step),
});

/** The header every card opens with: ferret, then the account and site the chain ENDS at, then the profile. */
export function grantFacts(card: SignInGrantCard, ferretName: string): RequestFacts {
  const last = card.steps.at(-1);
  const words = last === undefined ? undefined : stepWords(last);
  return { ferret: ferretName, account: words?.who, site: words?.where, profile: card.profile };
}

/** The sentence over the list: one sign-in, or a chain whose every account is named root first. */
export const grantLead = (card: SignInGrantCard, ferretName: string): string =>
  card.steps.length === 1
    ? `${ferretName} wants to sign in.`
    : `${ferretName} needs ${String(card.steps.length)} sign-ins, in this order. One yes covers all of them.`;

/** What a yes opens: the profile, not only the sites named (the owner accepted this on 17 Dec). */
export const grantScope = (card: SignInGrantCard, ferretName: string): string =>
  `A yes lets ${ferretName} work in profile ${card.profile}, with every site already signed in there, ${GRANT_LASTS}.`;

/** The line over a first-seen form's picture. */
export const FORM_WORDS =
  'This sign-in form is new to this machine. Your yes approves it once, and never again for that form.';

/** The line under the buttons at passkey strength. */
export const PASSKEY_WORDS = 'Then you confirm with your passkey.';
export const PASSKEY_MISSING_WORDS = 'This device cannot ask for a passkey, so it cannot give this yes.';
export const PASSKEY_DECLINED_WORDS = 'The passkey was not confirmed. Nothing was granted.';

/** What an answer means, in the owner's words; `done` is whether the card is finished with. */
export function answerOutcome(answer: SignInGrantAnswer): { readonly words: string; readonly done: boolean } {
  switch (answer.kind) {
    case 'granted':
      return { words: 'Yes. The ferret can sign in.', done: true };
    case 'declined':
      return { words: 'No. Nothing was granted.', done: true };
    case 'changed':
      return { words: 'This request changed while you looked at it. Nothing was granted. Read it again.', done: false };
    case 'no-card':
      return { words: 'This request has ended.', done: true };
  }
}
