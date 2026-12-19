import { describe, it } from 'bun:test';
import { SAVED_ACCOUNT_KEYS } from '@ferretry/core-vault/contract';
import should from 'should';
import { AccountSummarySchema, OWNER_ONLY_SUMMARY_KEYS } from '../../../contract/routes/index.ts';
import { AccountsSavedLogins } from '../../../daemon/lib/saved-logins-hook.ts';
import { AccountDirectory, type LoginDirectory, LoginStoreLock } from './lib.ts';
import { CLOCK, FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments } from './support.ts';

/**
 * THE VAULT READS SAVED ACCOUNTS THROUGH ITS OWN STRICT COPY OF THE SHAPE (`core/vault/.../borrowed.ts`). A key Accounts adds to an
 * account summary that the Vault's copy does not know makes every saved-login read fail ("Accounts answered a listing Ferretry cannot
 * read"): it happened once, when `kind` was added. The Vault's contract lists the keys its copy reads (`SAVED_ACCOUNT_KEYS`, kept true
 * by a Vault test); this fails the moment Accounts' summary grows a key that is neither on that list nor named owner-only (which the
 * hook leaves behind), and when the hook hands the Vault any key that is not on the list.
 */
describe('the Vault’s copy of the account summary and Accounts’ own', () => {
  it('should leave only keys the Vault reads once the owner-only keys are named, so neither side can drift alone', () => {
    const ours = Object.keys(AccountSummarySchema.shape);
    const owned = new Set(OWNER_ONLY_SUMMARY_KEYS);
    should(ours.filter(key => !owned.has(key) && !SAVED_ACCOUNT_KEYS.includes(key))).eql([]);
    // And an owner-only key that no longer exists in the summary is a stale name, not a protection.
    should(OWNER_ONLY_SUMMARY_KEYS.filter(key => !ours.includes(key))).eql([]);
    // Nor may the Vault read a key Accounts' summary no longer has.
    should(SAVED_ACCOUNT_KEYS.filter(key => !ours.includes(key))).eql([]);
  });

  it('should hand the Vault only keys it reads, from an account with every part filled in', async () => {
    const index = new MemoryLoginIndex();
    const directory = new AccountDirectory(index, new MemorySecretDocuments(), new FakeSecretCipher(), CLOCK, {
      lock: new LoginStoreLock(),
    });
    await directory.putAccount('HOME', {
      label: 'Home',
      username: 'me',
      password: 'a-long-enough-password-1',
      kind: 'api-key',
      note: { text: 'a note', private: false },
      extras: [{ label: 'Org', value: 'acme', sealed: false }],
      recoveryCodes: ['aaaa-1111', 'bbbb-2222'],
    });
    await directory.addSignIn('HOME', { place: { kind: 'site', domains: ['home.example'], match: [] } });
    const hook = new AccountsSavedLogins({
      logins: { accounts: directory } as unknown as LoginDirectory,
      choice: {} as never,
    });
    const listing = await hook.listing();
    should(Object.keys(listing.accounts[0] ?? {}).filter(key => !SAVED_ACCOUNT_KEYS.includes(key))).eql([]);
    should(Object.keys(listing.accounts[0] ?? {})).not.containEql('kind');
    should(JSON.stringify(listing)).not.match(/acme|a note|api-key|aaaa-1111/u);
  });
});
