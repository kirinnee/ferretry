import type { AccountsConfig } from './wire.ts';

/**
 * HOW STRONG A JUST-IN-TIME GRANT'S YES IS (W1-8; owner ruling 17 Dec, docs/input-requests.md "Just-in-time grant"):
 * `app` (default) is a plain yes in the Requests modal, `passkey` adds the owner's passkey to that yes, `off` asks
 * nothing (an Ask-first account is used with no ask). It is the `signInApproval` line of `accounts.yaml`.
 *
 * Turning it UP is free; turning it DOWN is a loosening, so Gate holds the edit for a passkey or the machine (docs/config-files.md).
 * The acts that outlast one login (Use automatically, a code seed, ...) ask a passkey whatever this says (W0-9).
 */
export type SignInApprovalStrength = NonNullable<AccountsConfig['signInApproval']>;

export const DEFAULT_SIGN_IN_APPROVAL: SignInApprovalStrength = 'app';

const RANK: Readonly<Record<SignInApprovalStrength, number>> = { off: 0, app: 1, passkey: 2 };

/** The strength in effect: the file's line, or `app` when it has none. */
export const signInApprovalStrength = (
  file: Pick<AccountsConfig, 'signInApproval'> | undefined,
): SignInApprovalStrength => file?.signInApproval ?? DEFAULT_SIGN_IN_APPROVAL;

/** Whether `after` asks for less than `before` did. */
const weakens = (before: SignInApprovalStrength, after: SignInApprovalStrength): boolean => RANK[after] < RANK[before];

/** The sentence a loosening edit is held under, or none: only a step DOWN counts. */
export function signInApprovalDifferences(
  before: Pick<AccountsConfig, 'signInApproval'>,
  after: Pick<AccountsConfig, 'signInApproval'> | undefined,
): readonly string[] {
  const was = signInApprovalStrength(before);
  const now = signInApprovalStrength(after);
  return weakens(was, now) ? [`lowers how strong a sign-in grant's yes is, from ${was} to ${now}`] : [];
}
