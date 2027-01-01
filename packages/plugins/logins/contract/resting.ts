/**
 * A Claude login that is RESTING: its short access token has run out and it still holds its renewal token. That is no work for
 * a person: Claude Code renews it itself the next time a ferret uses it (docs/account-model.md). One fact, one owner: every
 * surface (the Sign-ins tab, the pickers, setup, `fy login`) reads it here, and only a login whose own record says it has no
 * renewal token, or a renewal the harness really refused, says a person must act.
 */
import { harnessKeyOfWord, harnessWords } from './harness-words.ts';

/** What the page and `fy login` say for a resting login, in place of a due time or a brown line. */
export const RESTING_WORDS = 'Resting. It renews itself when a ferret uses it.';

/** The short status label of a resting login. */
export const RESTING_LABEL = 'Resting';

/** The least a surface needs to tell: the harness (plugin key or kind) and the status word with its reason. */
export interface RestingFacts {
  readonly harness: string;
  readonly status: { readonly word: string; readonly reason?: string | undefined };
}

/**
 * Claude Code's ONLY reason for "refresh due" is an access token run out with its renewal token held (Codex has three and
 * stays out), so the harness and the word say it: `restsWhenDue` in the harness table. A harness with no row there never
 * rests. A surface that has no reason (a runtime row) asks this.
 */
export const isRestingWord = (harness: string, word: string | undefined): boolean => {
  const key = harnessKeyOfWord(harness);
  return word === 'refresh_due' && key !== undefined && harnessWords(key)?.restsWhenDue === true;
};

/** The same fact for a login that carries its reason: the word and Claude's one reason for it. */
export const isResting = (login: RestingFacts): boolean =>
  isRestingWord(login.harness, login.status.word) &&
  (login.status.reason === undefined || login.status.reason === 'access_expired_refreshable');
