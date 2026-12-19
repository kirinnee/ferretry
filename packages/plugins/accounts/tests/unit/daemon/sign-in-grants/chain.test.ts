import { describe, it } from 'bun:test';
import should from 'should';
import type { SignInId } from '../../../../contract/routes/index.ts';
import { ChainAuthority, type ChainGrants } from '../../../../daemon/lib/sign-in-grants/chain.ts';

/**
 * WHAT AUTHORISES A PROVIDER PRESS (W1-4): only an approval bound to the live profile AND the exact relying-site ->
 * provider chain. Until W1-8's chain grant is attached nothing covers anything, and a standing rule for the provider's own
 * sign-in is not a source at all.
 */

const SITE = 'si_00000000000000a1' as SignInId;
const PROVIDER = 'si_00000000000000a2' as SignInId;
const OTHER = 'si_00000000000000a3' as SignInId;
const ask = { ferret: 'f1', identity: 'work', site: SITE, provider: PROVIDER };

/** A chain grant for exactly one ferret, profile and chain. */
const grantFor = (want: typeof ask): ChainGrants & { readonly asked: unknown[] } => {
  const asked: unknown[] = [];
  return {
    asked,
    inForce: async each => {
      asked.push(each);
      return (
        each.ferret === want.ferret &&
        each.identity === want.identity &&
        each.site === want.site &&
        each.provider === want.provider
      );
    },
  };
};

describe('ChainAuthority', () => {
  it('should cover nothing until a chain grant is attached, so every provider chain goes to the owner', async () => {
    should(await new ChainAuthority().covers(ask)).equal(false);
  });

  it('should be covered by an approval for this ferret, this profile and exactly this chain, asked with all of them', async () => {
    const chain = new ChainAuthority();
    const grants = grantFor(ask);
    chain.attach(grants);

    should(await chain.covers(ask)).equal(true);
    should(grants.asked).eql([ask]);
  });

  it('should not be covered after the route moves to another profile, or by a grant for another site, provider or ferret', async () => {
    const chain = new ChainAuthority();
    chain.attach(grantFor(ask));

    should(await chain.covers({ ...ask, identity: 'personal' })).equal(false);
    should(await chain.covers({ ...ask, site: OTHER })).equal(false);
    should(await chain.covers({ ...ask, provider: OTHER })).equal(false);
    should(await chain.covers({ ...ask, ferret: 'f2' })).equal(false);
  });

  it('should treat a source that fails as not covering', async () => {
    const chain = new ChainAuthority();
    chain.attach({
      inForce: async () => {
        throw new Error('gone');
      },
    });

    should(await chain.covers(ask)).equal(false);
  });
});
