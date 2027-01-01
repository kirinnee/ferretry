import { expect, test } from 'bun:test';
import { GIT_ACCOUNT_NOTES } from '../../../packages/core/mailbox/contract/index.ts';
import { GIT_IS_BACK, NO_ACCOUNT_NOW } from '../../../packages/plugins/git-accounts/daemon/features/launch/renewal.ts';

/** The Mailbox keeps only sentences it knows, and the chat takes only those off a message again. Git accounts may not import it, so here they meet. */
test('what Git accounts says to a ferret at rest is word for word what the Mailbox knows', () => {
  expect<readonly string[]>([NO_ACCOUNT_NOW, GIT_IS_BACK]).toEqual([GIT_ACCOUNT_NOTES.gone, GIT_ACCOUNT_NOTES.back]);
});
