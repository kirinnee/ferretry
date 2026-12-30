import { describe, it } from 'bun:test';
import should from 'should';
import type { BrowserLoginFacts } from '@ferretry/plugin-browsers/contract';
import { type AccountList, AccountListSchema, type IdentityLink, type Place } from '../../../contract/routes/index.ts';
import { IdentityRecovery } from '../../../daemon/lib/recovery.ts';

/**
 * LOGGED OUT → BACK IN (W-124 U7), on the decisions only: which identity a site is opened in, and the one next step of a
 * login page. The accounts and sites are synthetic (`*.example`); the pages are the facts Browsers would hand over.
 */

const AT = '2026-11-27T09:00:00.000Z';
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });
const account = (id: string, signIns: string[], username?: string) => ({
  kind: 'login',
  id,
  label: id,
  ...(username === undefined ? {} : { username }),
  fields: { password: true },
  factors: [],
  signIns,
  createdAt: AT,
  updatedAt: AT,
});
const signIn = (n: number, accountId: string, place: Place, via?: string) => ({
  id: SI(n),
  account: accountId,
  place,
  method: via === undefined ? { kind: 'password' } : { kind: 'google', via },
  ...(via === undefined ? {} : { via: { account: { id: via, label: via }, signIn: SI(1) } }),
  createdAt: AT,
  updatedAt: AT,
});

/** "Code Host" signs in with the IdP's account G (`idp.example`); `Plain` has a password of its own. */
const WORLD: AccountList = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [account('IDP_G', [SI(1)], 'gee'), account('CODEHOST', [SI(2)]), account('PLAIN', [SI(3)])],
  signIns: [
    signIn(1, 'IDP_G', site('idp.example')),
    signIn(2, 'CODEHOST', site('code.example'), 'IDP_G'),
    signIn(3, 'PLAIN', site('plain.example')),
  ],
});
const edge = (n: number, identity: string): IdentityLink => ({ signIn: SI(n), identity, seenAt: AT, how: 'filled' });

const page = (host: string, over: Partial<BrowserLoginFacts> = {}): BrowserLoginFacts => ({
  host,
  url: `https://${host}/home`,
  login: false,
  chooser: false,
  passwordForm: false,
  fields: [],
  buttons: [],
  verify: false,
  ...over,
});
const providerButton = {
  selector: 'a:nth-of-type(1)',
  label: 'Sign in with IdP',
  host: 'idp.example',
  url: 'https://idp.example/authorize',
  signIn: true,
  auth: true,
};

/** `covered`: whether existing authority covers a provider press in this chain (default: it does). */
function recovery(
  links: readonly IdentityLink[],
  over: {
    audit?: () => Promise<void>;
    covered?: boolean;
    whole?: (ask: unknown) => Promise<boolean>;
    world?: AccountList;
  } = {},
) {
  const presses: unknown[] = [];
  const chains: unknown[] = [];
  const guide = new IdentityRecovery({
    links: { links: async () => links },
    accounts: { list: async () => over.world ?? WORLD },
    ...(over.whole === undefined ? {} : { whole: over.whole as never }),
    audit: over.audit ?? (async press => void presses.push(press)),
    providerHosts: { google: ['idp.example'] },
    chainCovered: async chain => {
      chains.push(chain);
      return over.covered !== false;
    },
  });
  return { guide, presses, chains };
}
const ask = (identity: string, from: string, facts: BrowserLoginFacts) => ({ ferret: 'f1', identity, from, facts });

describe('which identity a site is opened in', () => {
  it('should name the identity its provider account is live in', async () => {
    should(await recovery([edge(1, 'work')]).guide.identityFor('code.example')).eql({ identity: 'work' });
  });

  it('should name every identity that holds it, never a silent pick, and none when nothing does', async () => {
    should(await recovery([edge(1, 'work'), edge(1, 'home')]).guide.identityFor('code.example')).eql({
      ambiguous: ['home', 'work'],
    });
    should(await recovery([]).guide.identityFor('code.example')).eql({ none: true });
  });
});

describe('a sign-out healed at the login wall', () => {
  it('should put "signed back in" on the log with the site and identity only, never a sign-in or a value', async () => {
    const { guide, presses } = recovery([edge(1, 'work')]);

    await guide.signedBack({ ferret: 'f1', identity: 'work', host: 'Code.Example' });

    should(presses).eql([{ ferret: 'f1', identity: 'work', host: 'code.example', step: 'signed-back-in' }]);
  });

  it('should say so when the log cannot take it, so the caller can tell the ferret', async () => {
    const { guide } = recovery([], {
      audit: async () => {
        throw new Error('the log is full');
      },
    });

    await should(guide.signedBack({ ferret: 'f1', identity: 'work', host: 'code.example' })).be.rejectedWith(
      'the log is full',
    );
  });
});

describe('the next step of a login page', () => {
  it('should press the provider button on the site, and log that press before answering', async () => {
    const { guide, presses } = recovery([edge(1, 'work')]);

    const act = await guide.next(
      ask('work', 'code.example', page('code.example', { login: true, buttons: [providerButton] })),
    );

    should(act).eql({ do: 'click', selector: 'a:nth-of-type(1)', origins: ['https://idp.example'], provider: true });
    should(presses).eql([
      { ferret: 'f1', identity: 'work', host: 'code.example', step: 'provider-button', signIn: SI(2) },
    ]);
  });

  it('should hand a provider press to the owner when no existing approval covers the chain, and press and log nothing', async () => {
    const { guide, presses, chains } = recovery([edge(1, 'work')], { covered: false });

    const act = await guide.next(
      ask('work', 'code.example', page('code.example', { login: true, buttons: [providerButton] })),
    );
    const chooser = await guide.next(
      ask(
        'work',
        'code.example',
        page('idp.example', {
          url: 'https://idp.example/choose',
          chooser: true,
          buttons: [
            { selector: 'b', label: 'Continue as gee', mentions: [0], auth: true, url: 'https://idp.example/go' },
          ],
        }),
      ),
    );

    should(act).eql({ do: 'hand-over', because: 'authority' });
    should(chooser).eql({ do: 'hand-over', because: 'authority' });
    should(presses).eql([]);
    should(chains[0]).eql({ ferret: 'f1', identity: 'work', site: SI(2), provider: SI(1) });
  });

  it('should hand a provider press to the owner when no authority source is wired at all', async () => {
    const guide = new IdentityRecovery({
      links: { links: async () => [edge(1, 'work')] },
      accounts: { list: async () => WORLD },
      audit: async () => undefined,
      providerHosts: { google: ['idp.example'] },
    });

    should(
      await guide.next(ask('work', 'code.example', page('code.example', { login: true, buttons: [providerButton] }))),
    ).eql({ do: 'hand-over', because: 'authority' });
  });

  it('should answer a probe the same but log no press, since nothing is pressed yet', async () => {
    const { guide, presses } = recovery([edge(1, 'work')]);

    const act = await guide.next({
      ...ask('work', 'code.example', page('code.example', { login: true, buttons: [providerButton] })),
      probe: true,
    });

    should(act).eql({ do: 'click', selector: 'a:nth-of-type(1)', origins: ['https://idp.example'], provider: true });
    should(presses).eql([]);
  });

  it('should press nothing when the log cannot be written', async () => {
    const { guide } = recovery([edge(1, 'work')], {
      audit: async () => {
        throw new Error('the log is full');
      },
    });

    const act = guide.next(
      ask('work', 'code.example', page('code.example', { login: true, buttons: [providerButton] })),
    );

    await should(act).be.rejectedWith('the log is full');
  });

  it('should press only a button that leads to the provider’s own host', async () => {
    const { guide, presses } = recovery([edge(1, 'work')]);
    const other = { selector: 'a:nth-of-type(2)', label: 'Sign in with Elsewhere', host: 'elsewhere.example' };

    should(await guide.next(ask('work', 'code.example', page('code.example', { buttons: [other] })))).eql({
      do: 'none',
    });
    should(presses).eql([]);
  });

  it('should press alice’s own entry on the chooser, found by the page’s word that a button names her', async () => {
    const { guide } = recovery([edge(1, 'work')]);
    const entry = {
      selector: 'button:nth-of-type(1)',
      label: 'Continue as [redacted]',
      mentions: [0],
      url: 'https://idp.example/choose',
      auth: true,
    };
    const other = { selector: 'button:nth-of-type(2)', label: 'Continue as someone else', mentions: [] };

    should(await guide.names({ identity: 'work', from: 'code.example' })).eql(['gee']);
    should(
      await guide.next(ask('work', 'code.example', page('idp.example', { chooser: true, buttons: [other, entry] }))),
    ).eql({
      do: 'click',
      selector: 'button:nth-of-type(1)',
      origins: ['https://idp.example'],
      provider: false,
    });
  });

  it('should ask the Vault to fill the provider’s own login form, never type a value itself', async () => {
    const { guide } = recovery([edge(1, 'work')]);
    const form = page('idp.example', {
      passwordForm: true,
      fields: [{ selector: 'input:nth-of-type(1)', role: 'password' }],
    });

    should(await guide.next(ask('work', 'code.example', form))).eql({ do: 'raise', signIn: SI(1) });
  });

  it('should hand a passkey or “verify it’s you” page to the owner and press nothing', async () => {
    const { guide, presses } = recovery([edge(1, 'work')]);

    const act = await guide.next(
      ask('work', 'code.example', page('idp.example', { verify: true, buttons: [providerButton] })),
    );

    should(act).eql({ do: 'hand-over' });
    should(presses).eql([]);
  });

  it('should do nothing for an identity or a host the graph has not proved', async () => {
    const { guide, presses } = recovery([edge(1, 'work')]);
    const facts = page('code.example', { login: true, buttons: [providerButton] });

    should(await guide.next(ask('home', 'code.example', facts))).eql({ do: 'none' });
    should(await guide.next(ask('work', 'plain.example', page('plain.example', { passwordForm: true })))).eql({
      do: 'none',
    });
    should(
      await guide.next(ask('work', 'code.example', page('evil.example', { login: true, buttons: [providerButton] }))),
    ).eql({
      do: 'none',
    });
    should(presses).eql([]);
  });

  it('should fill a password sign-in the site holds itself, only where the site shows its form', async () => {
    const { guide } = recovery([edge(3, 'work')]);
    const form = page('plain.example', {
      passwordForm: true,
      fields: [{ selector: 'input:nth-of-type(1)', role: 'password' }],
    });

    should(await guide.next(ask('work', 'plain.example', form))).eql({ do: 'raise', signIn: SI(3) });
    should(await guide.next(ask('work', 'plain.example', page('plain.example')))).eql({ do: 'none' });
  });

  it('should hand the page to the owner when the step reader could not read its form (W1-16), and raise when it could', async () => {
    const { guide } = recovery([edge(3, 'work')]);
    const form = (step: BrowserLoginFacts['step']) =>
      page('plain.example', {
        passwordForm: true,
        fields: [{ selector: 'input:nth-of-type(1)', role: 'password' }],
        ...(step === undefined ? {} : { step }),
      });
    const read = { kind: 'password', fields: [{ selector: 'input:nth-of-type(1)', role: 'password' }] } as const;

    should(await guide.next(ask('work', 'plain.example', form({ kind: 'unknown', why: 'unclear-box' })))).eql({
      do: 'hand-over',
      stop: { step: 'unknown', why: 'a box on the page is not one this sign-in can tell the purpose of' },
    });
    should(await guide.next(ask('work', 'plain.example', form({ kind: 'unknown', why: 'signup' })))).eql({
      do: 'hand-over',
      stop: { step: 'unknown', why: 'the page asks to create a password, not to sign in' },
    });
    // A confident step: the card asks for exactly the boxes the reader proved.
    should(await guide.next(ask('work', 'plain.example', form(read)))).eql({
      do: 'raise',
      signIn: SI(3),
      fields: read.fields,
    });
    // A page that gave no reading is what it was: the login facts decide.
    should(await guide.next(ask('work', 'plain.example', form(undefined)))).eql({ do: 'raise', signIn: SI(3) });
  });

  it('should leave a signed-in site’s unrelated provider link alone', async () => {
    const { guide, presses } = recovery([edge(1, 'work')]);
    const link = { ...providerButton, label: 'Star us on GitHub' };
    should(await guide.next(ask('work', 'code.example', page('code.example', { buttons: [link] })))).eql({
      do: 'none',
    });
    should(presses).eql([]);
  });

  it('should leave username-named links outside a provider chooser alone', async () => {
    const { guide, presses } = recovery([edge(1, 'work')]);
    const link = { selector: 'a', label: 'gee/x', mentions: [0], host: 'idp.example' };
    should(await guide.next(ask('work', 'code.example', page('idp.example', { buttons: [link] })))).eql({ do: 'none' });
    should(presses).eql([]);
  });

  it('should hand over a direct sign-in’s verification page even without a password form', async () => {
    const { guide, presses } = recovery([edge(3, 'work')]);
    should(await guide.next(ask('work', 'plain.example', page('plain.example', { login: true, verify: true })))).eql({
      do: 'hand-over',
    });
    should(presses).eql([]);
  });

  it('should ignore passkey mentions on a signed-in proven site but hand over actual login and provider challenges', async () => {
    const { guide, presses } = recovery([edge(1, 'work'), edge(3, 'work')]);
    for (const from of ['code.example', 'plain.example']) {
      should(await guide.next(ask('work', from, page(from, { verify: true })))).eql({ do: 'none' });
      should(await guide.next(ask('work', from, page(from, { login: true, verify: true })))).eql({ do: 'hand-over' });
    }
    should(await guide.next(ask('work', 'code.example', page('idp.example', { verify: true })))).eql({
      do: 'hand-over',
    });
    should(presses).eql([]);
  });

  it('should refuse logout destinations and ambiguous or foreign chooser entries', async () => {
    const { guide, presses } = recovery([edge(1, 'work')]);
    const logout = { ...providerButton, url: 'https://idp.example/Logout', auth: false };
    should(await guide.next(ask('work', 'code.example', page('code.example', { login: true, buttons: [logout] })))).eql(
      { do: 'none' },
    );
    const entry = {
      selector: 'button',
      label: '[redacted]',
      url: 'https://idp.example/choose',
      auth: true,
      mentions: [0],
    };
    for (const buttons of [
      [entry, { ...entry, selector: 'button:nth-of-type(2)' }],
      [{ ...entry, url: 'https://evil.example/choose' }],
    ])
      should(await guide.next(ask('work', 'code.example', page('idp.example', { chooser: true, buttons })))).eql({
        do: 'none',
      });
    should(presses).eql([]);
  });

  it('should reject malformed, credential-bearing and non-web destinations even when their declared host looks valid', async () => {
    const { guide, presses } = recovery([edge(1, 'work')]);
    for (const url of ['not a URL', 'https://someone@idp.example/authorize', 'https://foreign.example/authorize']) {
      const button = { ...providerButton, url };
      should(
        await guide.next(ask('work', 'code.example', page('code.example', { login: true, buttons: [button] }))),
      ).eql({ do: 'none' });
    }
    for (const url of [undefined, 'javascript:void(0)']) {
      const entry = { selector: 'button', label: '[redacted]', url, auth: true, mentions: [0] };
      should(
        await guide.next(ask('work', 'code.example', page('idp.example', { chooser: true, buttons: [entry] }))),
      ).eql({ do: 'none' });
    }
    should(presses).eql([]);
  });
});

describe('the sign-in root a recovery is keyed by', () => {
  it('should be the provider’s sign-in for a site that goes through one, so two sites under it share a root', async () => {
    const { guide } = recovery([edge(1, 'work')]);

    should(await guide.root({ identity: 'work', from: 'code.example' })).equal(SI(1));
  });

  it('should be the site’s own sign-in for a password sign-in', async () => {
    const { guide } = recovery([edge(3, 'work')]);

    should(await guide.root({ identity: 'work', from: 'PLAIN.example' })).equal(SI(3));
  });

  it('should be nothing for another identity or a site the graph does not hold', async () => {
    const { guide } = recovery([edge(1, 'work')]);

    should(await guide.root({ identity: 'home', from: 'code.example' })).equal(undefined);
    should(await guide.root({ identity: 'work', from: 'nowhere.example' })).equal(undefined);
  });
});

describe('whether a page was seen signed in', () => {
  const dep = (answer: boolean | 'throws') => {
    const asked: unknown[] = [];
    const guide = new IdentityRecovery({
      links: { links: async () => [] },
      accounts: { list: async () => WORLD },
      audit: async () => undefined,
      providerHosts: {},
      signedIn: async each => {
        asked.push(each);
        if (answer === 'throws') throw new Error('gone');
        return answer;
      },
    });
    return { guide, asked };
  };

  it('should ask the observer with the host in lower case, and say what it says', async () => {
    const { guide, asked } = dep(true);

    should(await guide.signedIn({ page: 'work-pg-1', identity: 'work', host: 'Code.Example', since: 7 })).equal(true);
    should(asked).eql([{ page: 'work-pg-1', identity: 'work', host: 'code.example', since: 7 }]);
  });

  it('should say no when the observer says no, fails, or is absent', async () => {
    should(await dep(false).guide.signedIn({ page: 'p', identity: 'work', host: 'a.example', since: 0 })).equal(false);
    should(await dep('throws').guide.signedIn({ page: 'p', identity: 'work', host: 'a.example', since: 0 })).equal(
      false,
    );
    const bare = new IdentityRecovery({
      links: { links: async () => [] },
      accounts: { list: async () => WORLD },
      audit: async () => undefined,
      providerHosts: {},
    });
    should(await bare.signedIn({ page: 'p', identity: 'work', host: 'a.example', since: 0 })).equal(false);
  });

  it('should tell the observer a wall showed, with the host in lower case, and do nothing when it is absent', async () => {
    const told: unknown[] = [];
    const guide = new IdentityRecovery({
      links: { links: async () => [] },
      accounts: { list: async () => WORLD },
      audit: async () => undefined,
      providerHosts: {},
      walled: async each => void told.push(each),
    });
    await guide.walled({ page: 'p', identity: 'work', host: 'A.Example' });
    should(told).eql([{ page: 'p', identity: 'work', host: 'a.example' }]);
    await new IdentityRecovery({
      links: { links: async () => [] },
      accounts: { list: async () => WORLD },
      audit: async () => undefined,
      providerHosts: {},
    }).walled({ page: 'p', identity: 'work', host: 'a.example' });
  });
});

describe('the sign-in turn Accounts gives Browsers', () => {
  it('should ask the profile lock when one is held, and hand back its lease', async () => {
    const asked: unknown[] = [];
    const lease = { release: () => undefined };
    const recovery = new IdentityRecovery({
      links: { links: async () => [] },
      accounts: { list: async () => WORLD },
      audit: async () => undefined,
      providerHosts: {},
      loginLock: {
        begin: async ask => {
          asked.push(ask);
          return lease;
        },
      },
    });

    should(await recovery.beginSignIn({ ferret: 'f1', page: 'site' })).equal(lease);
    should(asked).eql([{ ferret: 'f1', page: 'site' }]);
  });

  it('should give a turn at once when no lock is held', async () => {
    const recovery = new IdentityRecovery({
      links: { links: async () => [] },
      accounts: { list: async () => WORLD },
      audit: async () => undefined,
      providerHosts: {},
    });

    should(await recovery.beginSignIn({ ferret: 'f1', page: 'site' })).have.property('release');
  });
});

describe('the saved sign-in a page a ferret opened itself may be offered', () => {
  const ask = { ferret: 'f1', identity: 'work', origin: 'https://plain.example' };
  const deps = {
    links: { links: async () => [] },
    accounts: { list: async () => WORLD },
    audit: async () => undefined,
    providerHosts: {},
  };

  it('should hand the question on with the browser profile, and give back the one sign-in it names', async () => {
    const asked: unknown[] = [];
    const recovery = new IdentityRecovery({
      ...deps,
      savedFor: async question => {
        asked.push(question);
        return SI(3);
      },
    });

    should(await recovery.savedFor(ask)).equal(SI(3));
    should(asked).eql([{ ferret: 'f1', profile: 'work', origin: 'https://plain.example' }]);
  });

  it('should name none when nobody can answer the question', async () => {
    should(await new IdentityRecovery(deps).savedFor(ask)).equal(undefined);
  });
});

describe('a session that ran out: the whole sign-in as one request', () => {
  const form = page('plain.example', {
    passwordForm: true,
    fields: [{ selector: 'input:nth-of-type(1)', role: 'password' }],
  });
  const read = { kind: 'password', fields: [{ selector: 'input:nth-of-type(1)', role: 'password' }] } as const;

  it('should say whole when the grants say the owner answers with one press, naming the ferret, the profile, the sign-in and the account only', async () => {
    const asked: unknown[] = [];
    const { guide } = recovery([edge(3, 'work')], {
      whole: async ask => {
        asked.push(ask);
        return true;
      },
    });

    should(await guide.next(ask('work', 'plain.example', form))).eql({ do: 'raise', signIn: SI(3), whole: true });
    should(asked).eql([{ ferret: 'f1', profile: 'work', signIn: SI(3), account: 'PLAIN' }]);
    should(await guide.next(ask('work', 'plain.example', page('plain.example', { ...form, step: read })))).eql({
      do: 'raise',
      signIn: SI(3),
      fields: read.fields,
      whole: true,
    });
  });

  const plain: ReadonlyArray<readonly [string, ((ask: unknown) => Promise<boolean>) | undefined]> = [
    ['says no', async () => false],
    ['fails', async () => await Promise.reject(new Error('the grants cannot be read'))],
    ['is not wired', undefined],
  ];
  for (const [name, whole] of plain)
    it(`should raise as it always did when the reading ${name}`, async () => {
      const { guide } = recovery([edge(3, 'work')], whole === undefined ? {} : { whole });

      should(await guide.next(ask('work', 'plain.example', form))).eql({ do: 'raise', signIn: SI(3) });
    });

  it('should not say whole where the reader stopped, and should not even ask', async () => {
    const asked: unknown[] = [];
    const { guide } = recovery([edge(3, 'work')], {
      whole: async ask => {
        asked.push(ask);
        return true;
      },
    });

    const act = await guide.next(
      ask('work', 'plain.example', page('plain.example', { ...form, step: { kind: 'unknown', why: 'signup' } })),
    );

    should(act.do).equal('hand-over');
    should(asked).eql([]);
  });

  it('should not say whole on the provider’s own page of a sign-in through a provider, and should not ask', async () => {
    const asked: unknown[] = [];
    const { guide } = recovery([edge(1, 'work')], {
      whole: async ask => {
        asked.push(ask);
        return true;
      },
    });

    const act = await guide.next(
      ask(
        'work',
        'code.example',
        page('idp.example', { passwordForm: true, fields: [{ selector: 'input:nth-of-type(1)', role: 'password' }] }),
      ),
    );

    should(act).eql({ do: 'raise', signIn: SI(1) });
    should(asked).eql([]);
  });

  it('should not say whole for an account that holds no password, or a sign-in that is not a password one', async () => {
    const noPassword = AccountListSchema.parse({
      ...WORLD,
      accounts: WORLD.accounts.map(each => (each.id === 'PLAIN' ? { ...each, fields: { password: false } } : each)),
    });
    const google = AccountListSchema.parse({
      ...WORLD,
      signIns: WORLD.signIns.map(each => (each.id === SI(3) ? { ...each, method: { kind: 'google' } } : each)),
    });
    const yes = async (): Promise<boolean> => true;

    for (const world of [noPassword, google]) {
      const { guide } = recovery([edge(3, 'work')], { whole: yes, world });
      const act = await guide.next(ask('work', 'plain.example', form));

      should((act as { whole?: true }).whole).equal(undefined);
    }
  });
});
