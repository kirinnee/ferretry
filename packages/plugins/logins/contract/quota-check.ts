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
 *   - `no-number`: every check answered but none brought a number; the words say why, as Settings › Logins says it.
 *   - `failed`: no check brought a number and one was refused or did not answer (a refusal about one login lets the press go on to the
 *     next; "must unlock", "may not" and "no answer" stop it at once) (this device may not, or must unlock first, or the computer is away); the words are
 *     the ones the caller's own refusal sentence gives, so the button says what the Logins button says.
 */
import { quotaTogether } from './quota-together.ts';
import type { LoginView } from './wire.ts';

/** Said under a kind when a terminal login's check answered with no number. The words Settings › Logins has for the same case. */
export const NO_NUMBER_HOST =
  'No number came back. There is no sign-in file in its usual place (a Mac keeps it in the keychain), the sign-in ran out, or the company did not answer.';
/** Said when a login that is not a terminal's came back with no number. */
export const NO_NUMBER_OTHER = 'No number came back. This login shares no usage, or the company did not answer.';

export type QuotaCheckSaid =
  | { readonly kind: 'number' }
  | { readonly kind: 'no-number'; readonly words: string }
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
export async function checkTogetherKind(loginIds: readonly string[], hands: QuotaCheckHands): Promise<QuotaCheckSaid> {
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
  if (quotaTogether(checked, hands.now()).kinds.some(kind => kind.percent !== undefined)) return { kind: 'number' };
  if (failure !== undefined) return { kind: 'failed', words: failure };
  return { kind: 'no-number', words: checked.some(login => login.store === 'host') ? NO_NUMBER_HOST : NO_NUMBER_OTHER };
}
