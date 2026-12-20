/**
 * THE STOPPED-SIGN-IN CARD OF THE REQUESTS MODAL, as pure decisions (W1-17, https://ferretry-secrets.pages.dev/sign-in/ "Stuck?"):
 * which ferret, which account, site and profile; where the machine stopped and why; and what each answer means to the owner.
 * Nothing here reads a daemon or draws a thing.
 *
 * Every word is a fact the daemon told this app (the card's ferret, account, host, step and the machine's own sentence), never
 * the ask's text and never a word of the page: agenda text is every ferret's to read, and a ferret may not choose what the owner
 * reads before they decide.
 */
import type { SignInStopAnswer, SignInStopCard, SignInStopStep } from '../../contract/routes/index.ts';
import type { RequestFacts } from './sign-in-request.ts';

export const STOP_REQUEST_TITLE = 'Sign-in stopped';
export const STOP_FINISH = 'I’ll finish it';
export const STOP_STOP = 'Stop';

/** What each step is, in the owner's words. */
export const STEP_WORDS: Readonly<Record<SignInStopStep, string>> = {
  username: 'the username step',
  password: 'the password step',
  login: 'the sign-in button',
  code: 'the code step',
  picker: 'choosing an account',
  consent: 'a screen asking for permission',
  unknown: 'a screen it could not read',
  host: 'a site this sign-in is not set up for',
};

/** The header every card opens with: ferret, then the account, site and profile. */
export const stopFacts = (card: SignInStopCard, ferretName: string): RequestFacts => ({
  ferret: ferretName,
  account: card.account?.label,
  site: card.host,
  profile: card.profile,
});

/** The sentence over the picture: where it stopped, then the machine's own reason. */
export const stopLead = (card: SignInStopCard, ferretName: string): string =>
  `${ferretName}’s sign-in to ${card.host} stopped at ${STEP_WORDS[card.step]}: ${card.why}.`;

/** The line under the picture. */
export const PICTURE_WORDS = 'The machine’s window when it stopped. Password and code boxes are covered.';
export const NO_PICTURE_WORDS = 'The machine could not take a picture of its window.';

/** What each choice does, said before the owner picks. */
export const CHOICE_WORDS =
  'I’ll finish it opens the window for you to complete by hand; the machine then checks you are signed in. Stop closes the window and tells the ferret.';

/** What an answer means, in the owner's words; `done` is whether the card is finished with. */
export function stopOutcome(answer: SignInStopAnswer): { readonly words: string; readonly done: boolean } {
  if (answer.kind === 'no-request') return { words: 'This request has ended.', done: true };
  return answer.choice === 'finish'
    ? { words: 'The window is yours. Finish the sign-in, then hand it back.', done: true }
    : { words: 'Stopped. The window is closed and the ferret has been told.', done: true };
}
