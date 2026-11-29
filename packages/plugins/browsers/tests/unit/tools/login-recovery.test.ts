import { describe, it } from 'bun:test';
import should from 'should';
import type { BrowserIdentityGuide, BrowserLoginFacts, BrowserRecoveryAct } from '../../../contract/port.ts';
import { loginEvidenceSource, recogniseLogin } from '../../../daemon/challenges/recognise.ts';
import { LoginRecovery, type LoginRecoveryPorts } from '../../../daemon/tools/recovery.ts';

/**
 * A PAGE THAT OPENS ON A LOGIN IS SIGNED BACK IN BY WHAT ACCOUNTS SAYS (W-124 U7): Browsers' half. Pages and the guide are
 * fakes; the real Chrome journey is `accounts/tests/integration/daemon/identity-recovery-chrome.test.ts`.
 */

const facts = (host: string, over: Partial<BrowserLoginFacts> = {}): BrowserLoginFacts => ({
  host,
  passwordForm: false,
  fields: [],
  buttons: [],
  verify: false,
  ...over,
});
const asked = { sessionId: 's1', page: 'site', identity: 'work', from: 'site.example' };

/** A world of pages: each step of the guide moves to the next page; the guide answers from `script`. */
function world(pages: readonly BrowserLoginFacts[], script: readonly BrowserRecoveryAct[]) {
  const seen: string[] = [];
  let at = 0;
  const raised: unknown[] = [];
  const guide: BrowserIdentityGuide = {
    identityFor: async () => ({ none: true }),
    names: async () => ['gee'],
    next: async () => {
      const act = script[Math.min(at, script.length - 1)] as BrowserRecoveryAct;
      seen.push(JSON.stringify(act));
      return act;
    },
  };
  const ports = (raise: LoginRecoveryPorts['raise']): LoginRecoveryPorts => ({
    guide: () => guide,
    browser: {
      scriptOnPage: async (_s, _k, script) => {
        should(script.source).containEql('"gee"');
        return { text: JSON.stringify({ ...(pages[Math.min(at, pages.length - 1)] as object), text: '' }) };
      },
      actOnPage: async (_s, _k, action) => {
        seen.push(JSON.stringify(action));
        at += 1;
        return {};
      },
    },
    raise: async (ferret, card) => {
      raised.push(card);
      at += 1;
      return await raise(ferret, card);
    },
    sleep: async () => undefined,
  });
  return { ports, seen, raised };
}

describe('the recovery loop of a page that opened on a login', () => {
  it('should press what the guide names, then raise the Vault’s card for a login form, and say it is back in', async () => {
    const { ports, seen, raised } = world(
      [
        facts('site.example', { buttons: [{ selector: 'a', label: 'Sign in', host: 'idp.example' }] }),
        facts('idp.example', {
          passwordForm: true,
          fields: [
            { selector: 'input:nth-of-type(1)', role: 'username' },
            { selector: 'input:nth-of-type(2)', role: 'password' },
          ],
        }),
        facts('site.example'),
      ],
      [{ do: 'click', selector: 'a' }, { do: 'raise', signIn: 'si_1' }, { do: 'none' }],
    );

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked);

    should(said).containEql('signed back in');
    should(seen.slice(0, 2)).eql(['{"do":"click","selector":"a"}', '{"action":"click","selector":"a"}']);
    should(raised).have.length(1);
    should(raised[0]).match({
      target: { kind: 'page', key: 'site' },
      secretHint: 'si_1',
      fields: [
        { id: 'username', sensitivity: 'plain', element: { kind: 'selector', selector: 'input:nth-of-type(1)' } },
        { id: 'password', sensitivity: 'secret', element: { kind: 'selector', selector: 'input:nth-of-type(2)' } },
      ],
    });
  });

  it('should stop at the owner’s card when no standing rule covers the login, and type nothing', async () => {
    const { ports } = world(
      [facts('idp.example', { passwordForm: true, fields: [{ selector: 'input', role: 'password' }] })],
      [{ do: 'raise', signIn: 'si_1' }],
    );

    const said = await new LoginRecovery(ports(async () => 'asked')).recover(asked);

    should(said).containEql('No standing rule covers it');
    should(said).containEql('Nothing was typed');
  });

  it('should hand the page to the owner for a passkey, and press and raise nothing', async () => {
    const { ports, seen, raised } = world([facts('idp.example', { verify: true })], [{ do: 'hand-over' }]);

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked);

    should(said).containEql('passkey or to verify it is you');
    should(seen).eql(['{"do":"hand-over"}']);
    should(raised).eql([]);
  });

  it('should say nothing when the page shows no login the guide acts on', async () => {
    const { ports } = world([facts('site.example')], [{ do: 'none' }]);

    should(await new LoginRecovery(ports(async () => 'filled')).recover(asked)).equal(undefined);
  });

  it('should stop when the page does not change after a step, instead of pressing the same thing again', async () => {
    const same = facts('idp.example', { buttons: [{ selector: 'b', label: 'Continue', mentions: [0] }] });
    const { ports } = world([same, same, same], [{ do: 'click', selector: 'b' }]);

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked);

    should(said).containEql('the page did not change');
  });
});

describe('which identity a site is opened in, as the tools ask', () => {
  const answering = (answer: Awaited<ReturnType<BrowserIdentityGuide['identityFor']>>) =>
    new LoginRecovery({
      guide: () => ({ identityFor: async () => answer, names: async () => [], next: async () => ({ do: 'none' }) }),
      browser: { scriptOnPage: async () => ({}), actOnPage: async () => ({}) },
      raise: async () => 'refused',
      sleep: async () => undefined,
    });

  it('should open in the identity the graph names when none is named, and recover there', async () => {
    const held = await answering({ identity: 'work' }).identityFor({ url: 'http://code.example/path' });

    should(held?.identity).equal('work');
    should(held?.refused).equal(undefined);
  });

  it('should refuse, naming the candidates, when several hold the site and none is named', async () => {
    const held = await answering({ ambiguous: ['home', 'work'] }).identityFor({ url: 'http://code.example/' });

    should(held?.refused).containEql('(home, work)');
  });

  it('should leave a named identity alone, and say nothing for a site the graph does not hold or a non-web address', async () => {
    should(
      await answering({ ambiguous: ['home', 'work'] }).identityFor({ url: 'http://code.example/', identity: 'work' }),
    ).equal(undefined);
    should(await answering({ identity: 'work' }).identityFor({ url: 'http://code.example/', identity: 'home' })).equal(
      undefined,
    );
    should(await answering({ none: true }).identityFor({ url: 'http://code.example/' })).equal(undefined);
    should(await answering({ identity: 'work' }).identityFor({ url: 'about:blank' })).equal(undefined);
    should(await answering({ identity: 'work' }).identityFor({})).equal(undefined);
  });
});

describe('what a page shows of its login (recogniseLogin)', () => {
  it('should read the fields, buttons and their hosts, and a host lower-cased', () => {
    const read = recogniseLogin({
      host: 'IDP.Example:8443',
      fields: [
        { selector: 'input:nth-of-type(1)', role: 'username' },
        { selector: 'input:nth-of-type(2)', role: 'password' },
        { selector: 'input:nth-of-type(3)', role: 'nonsense' },
      ],
      buttons: [{ selector: 'a:nth-of-type(1)', label: 'Sign in', host: 'idp.example', mentions: [0, 'x'] }],
      text: 'Welcome',
    });

    should(read).eql({
      host: 'idp.example:8443',
      passwordForm: true,
      fields: [
        { selector: 'input:nth-of-type(1)', role: 'username' },
        { selector: 'input:nth-of-type(2)', role: 'password' },
      ],
      buttons: [{ selector: 'a:nth-of-type(1)', label: 'Sign in', host: 'idp.example', mentions: [0] }],
      verify: false,
    });
  });

  it('should see a passkey or "verify it’s you" page, and read an answer it does not know as no page', () => {
    should(
      recogniseLogin({ host: 'a.example', fields: [], buttons: [], text: 'Use your passkey to continue' })?.verify,
    ).equal(true);
    should(
      recogniseLogin({ host: 'a.example', fields: [], buttons: [], text: 'Please verify it’s you' })?.verify,
    ).equal(true);
    should(recogniseLogin(null)).equal(undefined);
    should(recogniseLogin({ host: '', fields: [] })).equal(undefined);
    should(recogniseLogin('nonsense')).equal(undefined);
  });

  it('should carry the names Accounts asked about into the page’s own function, lower-cased and quoted', () => {
    should(loginEvidenceSource(['Gee "G"'])).containEql('["gee \\"g\\""]');
  });
});
