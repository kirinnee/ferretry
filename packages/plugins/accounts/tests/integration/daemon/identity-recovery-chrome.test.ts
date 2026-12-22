import { afterAll, beforeAll, describe, it } from 'bun:test';
import should from 'should';
import type { AccountKey } from '../../../contract/routes/index.ts';
import { totpCode } from '../../../daemon/lib/totp.ts';
import { IDP_PASSWORD, IDP_TOTP_PARAMETERS, IDP_TOTP_SEED } from '../../support/synthetic-idp.ts';
import {
  SESSION,
  PAGE,
  owner,
  state,
  fixture,
  pages,
  transcript,
  typed,
  presses,
  logins,
  identities,
  inputs,
  act,
  tool,
  pageText,
  pendingCards,
  typeSaved,
  aliceIn,
  identityAtIdp,
  recoveryNext,
  aliceRule,
  startWorld,
  stopWorld,
} from '../../support/daemon/identity-recovery-world.ts';

/** The journey itself: logged out, then back in, by the chooser, by a standing rule or through one owner card. The world is in `identity-recovery-world.ts`. */
describe.if(process.platform === 'linux')('logged out → back in, with no value reaching the agent (W-124 U7)', () => {
  beforeAll(async () => {
    await startWorld();
  }, 60_000);

  afterAll(stopWorld);

  it('should press the chooser, with no owner card, and say it could not confirm the sign-in, when the site logs out and the agent names no identity', async () => {
    // Arrange — the setup of U6: alice signs into the IdP in the identity `work` (saved password, then her code), then the site through it.
    const opened = await pages.openPage(SESSION, PAGE, { identity: 'work', url: fixture.idpUrl('/login') });
    const lifetime = pages.pageLifetime(opened.id);
    if (lifetime === undefined) throw new Error('expected the opened page lifetime');
    identities.landed(opened.id, opened.url, lifetime.id);
    await typeSaved('#username', 'username');
    await typeSaved('#password', 'password');
    await act({ action: 'click', selector: '#submit' });
    await typeSaved('#code', 'totp');
    await act({ action: 'click', selector: '#submit' });
    should(await act({ action: 'navigate', url: fixture.idpUrl('/home') })).containEql('IdP: signed in as');
    should(state.document.links.map(each => each.identity)).eql(['work']);
    await act({ action: 'navigate', url: fixture.siteUrl('/') });
    await act({ action: 'click', selector: '#signin' });
    should(await act({ action: 'click', selector: '#choose-alice' })).containEql('Site: signed in as');

    // Act — the site logs out; the agent opens it naming no identity.
    await act({ action: 'navigate', url: fixture.siteUrl('/logout') });
    const opening = await tool({ tool: 'browser.open', name: 'site', url: fixture.siteUrl('/') });

    // Assert — it landed in `work` and was signed back in through the provider's button and alice on the chooser; no card.
    should(opening).containEql('in identity work');
    // W1-14: "signed back in" is logged only on the identity observer's proof, which is a saved login the Vault typed into this
    // page. A chooser round trip through a provider session that is still live types nothing, so it is NOT proof: the page is
    // signed in (read below), recovery says it could not confirm that and logs nothing (fail closed, a declared gap).
    should(opening).containEql('could not confirm you are signed in');
    should(opening).not.containEql('signed back in');
    should(await pageText('site')).containEql('Site: signed in as');
    should((await pages.status(SESSION)).pages.find(each => each.name === 'site')?.identity).equal('work');
    should(await pendingCards()).eql([]);
    should(presses.map(each => (each as { step: string }).step)).eql(['provider-button', 'account-chooser']);
    should(JSON.stringify(presses)).not.containEql(IDP_PASSWORD);
  }, 180_000);

  it('should raise ONE owner card and type nothing when the IdP is logged out too and no standing rule covers alice', async () => {
    // Arrange — the IdP logs out (in `work`) and the site too; no rule.
    const typedBefore = typed.length;
    await act({ action: 'navigate', url: fixture.idpUrl('/logout') });
    await act({ action: 'navigate', url: fixture.siteUrl('/logout') });

    // Act
    const opening = await tool({ tool: 'browser.open', name: 'site2', url: fixture.siteUrl('/') });

    // Assert — recovery reached the IdP's login, raised the Vault's card for the owner and typed nothing.
    should(opening).containEql('No standing rule covers it');
    const cards = await pendingCards();
    should(cards).have.length(1);
    should(typed.length).equal(typedBefore);
    const username = await pages.scriptOnPage(SESSION, 'site2', {
      source: '() => document.querySelector("#username").value',
    });
    should(username.text).equal('""');
    await inputs.cancel(SESSION, (cards[0] as { id: string }).id, owner);
  }, 120_000);

  it('should fill alice’s password and code through the Vault under a standing rule, and the agent sees no value', async () => {
    // Arrange — the owner approved alice's IdP sign-in as a standing rule (password and code); still logged out at the IdP.
    state.claimsHttps = true;
    const key = (await logins.accounts.seedTarget('ALICE')).key as AccountKey;
    const rule = aliceRule(
      ['username', 'password', 'totp'],
      [
        await identityAtIdp(`/login?next=${recoveryNext()}`, { username: '#username', password: '#password' }),
        await identityAtIdp(`/totp?next=${recoveryNext()}`, { totp: '#code' }),
      ],
    );
    state.ruleRecords = [{ ...rule, body: { ...rule.body, pins: { ...rule.body.pins, accountKey: key } } }];
    const typedBefore = typed.length;
    await act({ action: 'navigate', url: fixture.siteUrl('/logout') });

    // Act
    const opening = await tool({ tool: 'browser.open', name: 'site3', url: fixture.siteUrl('/') });
    state.claimsHttps = false;

    // Assert — signed back in at the site, her password and a code were typed by the Vault, and none reached the agent.
    should(await pageText('site3')).containEql('Site: signed in as');
    should(opening).containEql('signed back in');
    should(typed.length).be.aboveOrEqual(typedBefore + 2);
    should(await pendingCards()).eql([]);
    const everything = [transcript.join('\n'), JSON.stringify(presses), JSON.stringify(state.document)].join('\n');
    for (const value of [
      IDP_PASSWORD,
      IDP_TOTP_SEED,
      ...typed,
      totpCode(IDP_TOTP_SEED, IDP_TOTP_PARAMETERS, Date.now()) ?? '?',
    ])
      should(everything).not.containEql(value);
  }, 180_000);

  it('should tell the agent which identities hold alice, and open and press nothing, when two do', async () => {
    // Arrange — alice is signed into the IdP in a second identity as well.
    state.document = { ...state.document, links: [...state.document.links, aliceIn('other')] };
    const before = presses.length;
    const pagesBefore = (await pages.status(SESSION)).pages.length;

    // Act
    const opening = await tool({ tool: 'browser.open', name: 'site4', url: fixture.siteUrl('/') });

    // Assert
    should(opening).containEql('more than one browser identity (other, work)');
    should(presses.length).equal(before);
    should((await pages.status(SESSION)).pages.length).equal(pagesBefore);
  }, 120_000);
});
