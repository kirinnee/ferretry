/**
 * A Claude login that is RESTING: its short access token has run out and it still holds its renewal token. That is no work for
 * a person: Claude Code renews it itself the next time a ferret uses it (docs/account-model.md). One fact, one owner: every
 * surface (the Sign-ins tab, the pickers, setup, `fy login`) reads it here, and only a login whose own record says it has no
 * renewal token, or a renewal the harness really refused, says a person must act.
 */

/** What the page and `fy login` say for a resting login, in place of a due time or a brown line. */
export const RESTING_WORDS = 'Resting. It renews itself when a ferret uses it.';

/** The short status label of a resting login. */
export const RESTING_LABEL = 'Resting';

/** The least a surface needs to tell: the harness (plugin key or kind) and the status word with its reason. */
export interface RestingFacts {
  readonly harness: string;
  readonly status: { readonly word: string; readonly reason?: string | undefined };
}

/** Claude Code only: Codex keeps its own words. Its access token run out with the renewal token held, and nothing refused. */
export const isResting = (login: RestingFacts): boolean =>
  (login.harness === 'claude-code' || login.harness === 'claude') &&
  login.status.word === 'refresh_due' &&
  login.status.reason === 'access_expired_refreshable';
