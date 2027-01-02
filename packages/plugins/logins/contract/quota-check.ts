/**
 * THE PRESS OF "Check now" UNDER A KIND THAT HAS NO NUMBER, on the first page and in Insights (one rule, said once).
 *
 * One press reads every login of THAT kind that nobody has measured, one after another, through the route Logins and Runtimes already
 * use (`POST /v1/logins/:loginId/check`: it reads a terminal login's usage with its own sign-in, and for a Codex login Ferretry keeps
 * it is the known refresh; it starts no ferret and spends nothing). Only a person's press calls it: opening a page, a timer and a
 * second press while one runs never do. This function holds no state: the caller says when it runs and keeps the "running" word.
 *
 * What it answers is what a person is told next, never the old calm line again as if nothing had happened:
 *   - `number`: at least one check brought a week; the caller reads the list once more and the number stands there.
 *   - `no-number`: every check answered but none brought a number; the words say the reason where the program knows it (the login's own
 *     status), else what to do. They are never a list of guesses.
 *   - `failed`: no check brought a number and one was refused or did not answer (a refusal about one login lets the press go on to the
 *     next; "must unlock", "may not" and "no answer" stop it at once); the words are
 *     the ones the caller's own refusal sentence gives, so the button says what the Logins button says.
 */
import { chipNames } from './login-names.ts';
import { quotaTogether } from './quota-together.ts';
import type { LoginView } from './wire.ts';

/**
 * Said when a check answered and brought no number and the program knows no reason: a person is told what to DO, with the link inside
 * the sentence. Never a guess said as a fact: where the program does know the reason (the login's own status), THAT is said instead.
 */
export const NO_NUMBER_WORDS = 'No number came. Try again later, or sign in again in Logins.';

/**
 * The same, where a login of the kind is KNOWN signed out: its own line already says to sign in, so the sentence does not send a person
 * to Logins a second time.
 */
export const NO_NUMBER_WORDS_SIGNED_OUT = 'No number came. Try again later.';

export type QuotaCheckSaid =
  | { readonly kind: 'number' }
  /** `linked: false`: the words name no place, so no link to Logins is added at their end. */
  | { readonly kind: 'no-number'; readonly words: string; readonly linked?: false }
  | { readonly kind: 'failed'; readonly words: string };

export interface QuotaCheckHands {
  /** `POST /v1/logins/:loginId/check` on the computer whose block it is. */
  readonly check: (loginId: string) => Promise<LoginView>;
  /** One readable sentence for a refusal or a failure to answer. */
  readonly said: (error: unknown) => string;
  readonly now: () => number;
}

/** The refusals that are about THIS login only (it is gone, or a check is not possible for it): the next login is still asked. */
const ABOUT_THIS_LOGIN = new Set(['fleet_credential_unavailable', 'fleet_credential_unknown']);

/**
 * Whether a failure concerns only the login that was asked. Any other (this device may not, must unlock first, the computer does not
 * answer) is the same for every login, so the press stops at it: a person is not asked for a passkey again for each one.
 */
export const aboutThisLoginOnly = (error: unknown): boolean => {
  const code = typeof error === 'object' && error !== null ? (error as { readonly code?: unknown }).code : undefined;
  return typeof code === 'string' && ABOUT_THIS_LOGIN.has(code);
};

/**
 * Check the logins of `loginIds` one after another. A failure about one login does not keep the next, healthy one from being asked;
 * a failure that would be the same for every login (must unlock, may not, no answer) stops the press at once. A number from any is
 * a number; else the first failure's sentence; else no number. An empty list checks nothing and says there is no number.
 */
export async function checkTogetherKind(
  loginIds: readonly string[],
  hands: QuotaCheckHands,
  /** `signedOut`: a login of this kind is known signed out (its own line says so). */
  options: { readonly signedOut?: boolean } = {},
): Promise<QuotaCheckSaid> {
  const checked: LoginView[] = [];
  let failure: string | undefined;
  for (const loginId of loginIds) {
    try {
      checked.push(await hands.check(loginId));
    } catch (error) {
      failure ??= hands.said(error);
      if (!aboutThisLoginOnly(error)) break;
    }
  }
  // A login that counts by its OLD number was not helped by the press: only a number read lately is one.
  if (quotaTogether(checked, hands.now()).rows.some(row => row.counts && row.age === undefined))
    return { kind: 'number' };
  if (failure !== undefined) return { kind: 'failed', words: failure };
  const known = checked.flatMap(login => {
    // Another login was checked besides this signed-out one: its own line says so (after the list is read again), not the answer too.
    if (isSignedOut(login) && checked.length > 1) return [];
    const why = knownReason(login);
    return why === undefined ? [] : [`${chipNames([login])[0] ?? ''}: ${why}`];
  });
  if (known.length > 0) return { kind: 'no-number', words: known.join(' ') };
  // A login the press found signed out has its own line now: the sentence does not say it again, nor send a person to Logins for it.
  return options.signedOut === true || checked.some(isSignedOut)
    ? { kind: 'no-number', words: NO_NUMBER_WORDS_SIGNED_OUT, linked: false }
    : { kind: 'no-number', words: NO_NUMBER_WORDS };
}

const isSignedOut = (login: LoginView): boolean => login.status.word === 'needs_sign_in';

/**
 * The reason the program KNOWS for a login that answered with no number, in easy words, or nothing where it does not know (the caller
 * then says what to do). Never a guess: only what the login's own status says.
 */
function knownReason(login: LoginView): string | undefined {
  if (login.status.reason === 'usage_scope_unavailable') return 'it works, but its kind gives no usage numbers.';
  if (login.status.reason === 'access_expired_refreshable') return 'no number until it is used again.';
  if (login.status.word === 'ready') return undefined;
  const said = login.status.explanation.trim();
  return said === '' ? undefined : said;
}
