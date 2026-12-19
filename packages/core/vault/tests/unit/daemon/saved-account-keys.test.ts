import { describe, expect, it } from 'bun:test';
import { SAVED_ACCOUNT_KEYS } from '../../../contract/index.ts';
import { AccountListSchema } from '../../../daemon/lib/inputs/borrowed.ts';

/**
 * The contract's list of account keys is what Accounts checks its own summary against; this ties it to the strict schema the Vault
 * really parses a listing with, so the list cannot go stale (and a key added to one side alone fails a test, not a saved login).
 */
describe('the account keys the Vault reads', () => {
  it('should be exactly the keys of the strict account schema its saved-login listing is parsed with', () => {
    const accounts = AccountListSchema.shape.accounts as unknown as {
      def: { innerType: { element: { shape: Record<string, unknown> } } };
    };
    expect(Object.keys(accounts.def.innerType.element.shape).toSorted()).toEqual([...SAVED_ACCOUNT_KEYS].toSorted());
  });
});
