import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { GitAccountId } from './wire.ts';

/**
 * A plugin that made something on GitHub with an account's token (a webhook) takes it down BEFORE the token is forgotten,
 * the way a project's SSH key is. It is asked while the token still exists; it answers the names of the things GitHub would
 * not remove, which the disconnect answer then tells the person (they delete those on GitHub). It never throws for a
 * refusal; a throw is read as "could not say" and the disconnect names nothing it did not hear of.
 */
export interface GitAccountRetirer {
  retire(id: GitAccountId): Promise<readonly string[]>;
}

export const GitAccountRetirers = defineHook('git-accounts.retirers', {
  mode: 'contribute',
  item: z.custom<GitAccountRetirer>(
    value => typeof value === 'object' && value !== null && typeof (value as GitAccountRetirer).retire === 'function',
    'a retirer has a retire(accountId) function',
  ),
});
