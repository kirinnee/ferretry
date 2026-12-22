/**
 * WHAT THE VAULT READS THROUGH `input.saved:saved` → `grants()` (docs/input-requests.md, "Standing rule fills"): the real
 * hook, the real rule source, the real rule service and the real matcher. A rule that covers a card is a match the Vault
 * types under; a revoked rule, a suspended one, a script that ran and an Accounts that provides no source are not, so the
 * card is the owner's. (Task plans, which were a second source here, are gone.)
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { AccountId, AccountKey, SignInRuleId } from '../../../contract/routes/index.ts';
import { AccountsSavedLogins } from '../../../daemon/lib/saved-logins-hook.ts';
import { SignInGrantLedger } from '../../../daemon/lib/sign-in-grants/ledger.ts';
import { RuleSignInGrants } from '../../../daemon/lib/sign-in-grants/rules.ts';
import type { SignInGrantSource } from '../../../daemon/lib/sign-in-grants/source.ts';
import { AccountVault, LoginDirectory } from '../../unit/daemon/lib.ts';
import { deviceOwner, KEY, NOW, approved, world } from '../../unit/daemon/sign-in-rules/support.ts';
import { CLOCK, CountingSealed, FakeSecretCipher, MemoryLoginIndex } from '../../unit/daemon/support.ts';

const SESSION = 'mvv6b4qw-49d0158d';
const LOGIN = { sessionId: SESSION, project: undefined, roles: ['username', 'password'] as const, now: NOW };

/** The source as `buildRules` composes it, reached the way the Vault reaches it: through the hook. */
async function composed() {
  const w = await world();
  const ledger = new SignInGrantLedger();
  const keys = async (): Promise<AccountKey | undefined> => KEY as AccountKey;
  const grants = new RuleSignInGrants({
    rules: w.service,
    ledger,
    keys,
    terminal: () => true,
    // W1-12: a page rule fills only while its account reads Use automatically; this world has that switch on.
    switchAuto: () => true,
    stampedProject: async () => undefined,
    clock: { now: () => w.clock.now },
  });
  const index = new MemoryLoginIndex();
  const sealed = new CountingSealed();
  const cipher = new FakeSecretCipher();
  const hook = new AccountsSavedLogins({
    logins: new LoginDirectory(index, sealed, cipher, CLOCK),
    vault: new AccountVault(index, sealed, cipher),
    choice: { of: async () => ({}) },
    grants,
  });
  return { w, hook, offered: hook.grants() as SignInGrantSource };
}

describe('Accounts offers the Vault what the owner approved in advance, through the hook', () => {
  it('I131 should offer the one source: the standing rules', async () => {
    const { w, offered } = await composed();
    const { view } = await approved(w);

    should(offered.enabled()).equal(true);
    should(offered.of(SESSION).map(grant => grant.id)).eql([`rule:${view.id}:1`]);
    should(await offered.keyOf('GITHUB_WORK' as AccountId)).equal(KEY);
    should(offered.holds(offered.of(SESSION)[0] as never, LOGIN)).equal(true);
  });

  it('should leave every card to the owner when no source is provided (Accounts built none)', () => {
    const index = new MemoryLoginIndex();
    const bare = new AccountsSavedLogins({
      logins: new LoginDirectory(index, new CountingSealed(), new FakeSecretCipher(), CLOCK),
      choice: { of: async () => ({}) },
    });

    should(bare.grants()).equal(undefined);
  });

  it('should stop offering a standing rule the owner revoked, so its sign-in is the owner’s again', async () => {
    const { w, offered } = await composed();
    const { view } = await approved(w);
    const [grant] = offered.of(SESSION);
    should(offered.holds(grant as never, LOGIN)).equal(true);

    await w.service.revoke(deviceOwner(), view.id as SignInRuleId);

    should(offered.of(SESSION)).eql([]);
    should(offered.holds(grant as never, LOGIN)).equal(false);
  });

  it('should refuse every rule while an agent script runs, and again once it ended', async () => {
    const { w, offered } = await composed();
    await approved(w);
    const [grant] = offered.of(SESSION);

    const end = offered.running?.() ?? (() => undefined);

    should(offered.holds(grant as never, LOGIN)).equal(false);
    should(offered.scriptedOrigins().running).equal(true);
    end();
    should(offered.holds(grant as never, LOGIN)).equal(true);
    should(offered.scriptedOrigins().running).equal(undefined);
  });

  it('should stop the rules pinned where a page script ran, in RAM at once and on disk after', async () => {
    const { w, offered } = await composed();
    await approved(w);
    const [grant] = offered.of(SESSION);

    offered.scriptedOn?.('github.com');

    should(offered.holds(grant as never, LOGIN)).equal(false);
    should(offered.scriptedOrigins().hosts.has('github.com')).equal(true);
    await new Promise(resolve => setTimeout(resolve, 5));
    should(w.store.document?.rules[0]?.suspended).not.equal(undefined);
    should(offered.of(SESSION)[0]?.state).equal('stopped');
  });
});
