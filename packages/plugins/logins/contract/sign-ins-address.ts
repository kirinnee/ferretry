/**
 * How the Sign-ins tab's one page is addressed: the hash `#machines/<machine>/sign-ins/<loginId>` (docs/design/account-model.md
 * §4.2). One spelling, said here, so the tab that reads it (Logins' app) and a view that links to it (Insights) cannot drift apart.
 */

/** The first word of a Machines hash, and the Sign-ins tab's own word in it. */
export const SIGN_INS_MACHINES = 'machines';
export const SIGN_INS_TAB = 'sign-ins';

/** The link to one login's page, or to the tab's list. */
export const signInsHash = (machine: string, loginId?: string): string =>
  `#${SIGN_INS_MACHINES}/${encodeURIComponent(machine)}/${SIGN_INS_TAB}${loginId === undefined ? '' : `/${encodeURIComponent(loginId)}`}`;
