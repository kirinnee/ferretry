import { describe, it } from 'bun:test';
import should from 'should';
import type { AccountKey, SignInId } from '../../../../contract/routes/index.ts';
import { ChainAuthority } from '../../../../daemon/lib/sign-in-grants/chain.ts';
import { SignInGrantLedger } from '../../../../daemon/lib/sign-in-grants/ledger.ts';
import { NO_SCRIPTED_ORIGINS, type SignInGrant } from '../../../../daemon/lib/sign-in-grants/matcher.ts';
import type { SignInGrantSource } from '../../../../daemon/lib/sign-in-grants/plans.ts';

/**
 * WHAT AUTHORISES A PROVIDER PRESS (W1-4): only a grant the owner already gave, in force, for the chain's own sign-in, that
 * still holds for this ferret. A live provider session alone is never authority.
 */

const SITE = 'si_00000000000000a1' as SignInId;
const PROVIDER = 'si_00000000000000a2' as SignInId;
const OTHER = 'si_00000000000000a3' as SignInId;
const KEY = `L${'a'.repeat(31)}` as AccountKey;
const ask = { ferret: 'f1', identity: 'work', site: SITE, provider: PROVIDER };

const grant = (signIn: SignInId, over: Partial<SignInGrant> = {}): SignInGrant => ({
  id: `rule:${signIn}:1`,
  source: 'rule',
  surface: 'page',
  signIn,
  accountKey: KEY,
  fields: new Set(['password']),
  pins: { placeKeys: ['idp.example'], recipeVersion: undefined, identities: undefined },
  expiresAt: 1,
  state: 'in-force',
  remaining: 3,
  ...over,
});

function covering(grants: SignInGrant[], holds = true) {
  const asked: unknown[] = [];
  const source: SignInGrantSource = {
    enabled: () => true,
    of: () => grants,
    keyOf: async () => KEY,
    ledger: new SignInGrantLedger(),
    used: () => undefined,
    stopped: async () => undefined,
    verify: async () => ({ ok: true }),
    holds: (_grant, at) => {
      asked.push(at);
      return holds;
    },
    projectOf: async () => 'proj',
    scriptedOrigins: () => NO_SCRIPTED_ORIGINS,
  };
  const chain = new ChainAuthority();
  chain.attach(source, () => 42);
  return { chain, asked };
}

describe('ChainAuthority', () => {
  it('should cover nothing until the grants are attached', async () => {
    should(await new ChainAuthority().covers(ask)).equal(false);
  });

  it('should be covered by an in-force grant for the provider’s or the site’s sign-in that still holds', async () => {
    for (const signIn of [PROVIDER, SITE]) {
      const { chain, asked } = covering([grant(signIn)]);
      should(await chain.covers(ask)).equal(true);
      should(asked).eql([{ sessionId: 'f1', project: 'proj', roles: [], now: 42 }]);
    }
  });

  it('should not be covered by a grant for another sign-in, a stopped or used-up one, a terminal one, or one that no longer holds', async () => {
    should(await covering([grant(OTHER)]).chain.covers(ask)).equal(false);
    should(await covering([grant(PROVIDER, { state: 'stopped' })]).chain.covers(ask)).equal(false);
    should(await covering([grant(PROVIDER, { state: 'used-up' })]).chain.covers(ask)).equal(false);
    should(await covering([grant(PROVIDER, { surface: 'terminal' })]).chain.covers(ask)).equal(false);
    should(await covering([grant(PROVIDER)], false).chain.covers(ask)).equal(false);
    should(await covering([]).chain.covers(ask)).equal(false);
  });
});
