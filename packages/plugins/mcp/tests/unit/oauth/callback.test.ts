import { describe, it } from 'bun:test';
import should from 'should';
import { type CallbackCheck, checkCallback, pwaRedirectUri } from '../../../daemon/lib/oauth/callback.ts';

const EXPECTED = {
  mode: 'pwa' as const,
  redirectUri: 'https://ferretry.example.test/oauth/mcp-callback',
  state: 'the-flow-state-0123456789abcdef',
  issuer: 'https://auth.example.com/tenant',
  requireIss: false,
  serverUrl: 'https://mcp.example.net/mcp',
  authorizeUrl: 'https://auth.example.com/tenant/authorize',
};

const CODE = 'code-SECRET-VALUE-0123456789';
const GOOD = `${EXPECTED.redirectUri}?code=${CODE}&state=${EXPECTED.state}&iss=${encodeURIComponent(EXPECTED.issuer)}`;

/** A refusal's sentence, which must never quote the code. */
function reason(check: CallbackCheck): string {
  if (check.kind !== 'refused') throw new Error('expected a refusal');
  should(check.reason).not.containEql(CODE);
  return check.reason;
}

describe('the MCP sign-in addresses', () => {
  describe('pwaRedirectUri', () => {
    it('should accept the callback page on HTTPS, or on HTTP at this machine, normalised', () => {
      should(pwaRedirectUri('https://ferretry.pages.dev/oauth/mcp-callback')).equal(
        'https://ferretry.pages.dev/oauth/mcp-callback',
      );
      should(pwaRedirectUri('HTTPS://Ferretry.Pages.Dev:443/oauth/mcp-callback')).equal(
        'https://ferretry.pages.dev/oauth/mcp-callback',
      );
      should(pwaRedirectUri('http://127.0.0.1:5173/oauth/mcp-callback')).equal(
        'http://127.0.0.1:5173/oauth/mcp-callback',
      );
    });

    it('should refuse anything else', () => {
      for (const raw of [
        'not a url',
        'http://ferretry.pages.dev/oauth/mcp-callback',
        'https://ferretry.pages.dev/elsewhere',
        'https://ferretry.pages.dev/oauth/mcp-callback?x=1',
        'https://ferretry.pages.dev/oauth/mcp-callback#x',
        'https://u:p@ferretry.pages.dev/oauth/mcp-callback',
        'javascript:alert(1)',
      ])
        should(pwaRedirectUri(raw)).be.undefined();
    });
  });

  describe('checkCallback', () => {
    it('should answer the code from a well-formed address, trimmed', () => {
      should(checkCallback(`  ${GOOD}\n`, EXPECTED)).deepEqual({ kind: 'code', code: CODE });
      should(
        checkCallback(`${EXPECTED.redirectUri}?state=${EXPECTED.state}&code=${CODE}&scope=a&session_state=s`, EXPECTED),
      ).deepEqual({
        kind: 'code',
        code: CODE,
      });
    });

    it('should refuse something that is not an address', () => {
      should(reason(checkCallback('just some text', EXPECTED))).match(/not a web address/u);
    });

    it('should refuse an address on another origin or path, naming the expected start', () => {
      should(reason(checkCallback(GOOD.replace('ferretry.example.test', 'evil.example'), EXPECTED))).containEql(
        EXPECTED.redirectUri,
      );
      should(reason(checkCallback(GOOD.replace('/oauth/mcp-callback', '/oauth/other'), EXPECTED))).match(
        /not the one/u,
      );
    });

    it('should refuse credentials, a fragment and repeated keys', () => {
      should(reason(checkCallback(GOOD.replace('https://', 'https://u:p@'), EXPECTED))).match(
        /parts a sign-in never has/u,
      );
      should(reason(checkCallback(`${GOOD}#frag`, EXPECTED))).match(/parts a sign-in never has/u);
      should(reason(checkCallback(`${GOOD}&code=again`, EXPECTED))).match(/parts a sign-in never has/u);
    });

    it('should refuse a missing or different state', () => {
      should(reason(checkCallback(`${EXPECTED.redirectUri}?code=${CODE}`, EXPECTED))).match(
        /different sign-in attempt/u,
      );
      should(reason(checkCallback(GOOD.replace(EXPECTED.state, 'other-state'), EXPECTED))).match(
        /different sign-in attempt/u,
      );
    });

    it('should turn a provider error into a fixed sentence, never the provider’s description', () => {
      const failed = (error: string, extra = '') =>
        `${EXPECTED.redirectUri}?error=${error}&error_description=${encodeURIComponent('attacker text')}&state=${EXPECTED.state}${extra}`;
      should(reason(checkCallback(failed('access_denied'), EXPECTED))).match(/declined/u);
      should(reason(checkCallback(failed('invalid_scope'), EXPECTED))).match(/would not grant/u);
      should(reason(checkCallback(failed('unauthorized_client'), EXPECTED))).match(
        /^auth\.example\.com does not let Ferretry sign in from this app address\./u,
      );
      should(reason(checkCallback(failed('server_error'), EXPECTED))).equal(
        'The provider says that sign-in did not finish. Start again.',
      );
      should(reason(checkCallback(failed('server_error'), EXPECTED))).not.containEql('attacker');
      should(reason(checkCallback(failed('access_denied', '&odd=1'), EXPECTED))).match(/parts a sign-in never has/u);
    });

    it('should refuse unexpected keys, another issuer, and a missing or malformed code', () => {
      should(reason(checkCallback(`${GOOD}&next=https://evil.example`, EXPECTED))).match(/parts a sign-in never has/u);
      should(
        reason(
          checkCallback(GOOD.replace(encodeURIComponent(EXPECTED.issuer), 'https%3A%2F%2Fevil.example'), EXPECTED),
        ),
      ).match(/different sign-in provider/u);
      should(
        checkCallback(
          GOOD.replace(encodeURIComponent(EXPECTED.issuer), `${encodeURIComponent(EXPECTED.issuer)}%2F`),
          EXPECTED,
        ),
      ).deepEqual({
        kind: 'code',
        code: CODE,
      });
      should(reason(checkCallback(`${EXPECTED.redirectUri}?state=${EXPECTED.state}`, EXPECTED))).match(
        /no sign-in code/u,
      );
      should(reason(checkCallback(`${EXPECTED.redirectUri}?state=${EXPECTED.state}&code=a%20b`, EXPECTED))).match(
        /no sign-in code/u,
      );
    });
  });
});

describe('checkCallback — RFC 9207', () => {
  const withoutIss = `${EXPECTED.redirectUri}?code=${CODE}&state=${EXPECTED.state}`;

  it('should refuse a missing iss from a provider that said it always sends one', () => {
    should(reason(checkCallback(withoutIss, { ...EXPECTED, requireIss: true }))).match(
      /does not say which sign-in provider/u,
    );
  });

  it('should accept a missing iss from a provider that never said it sends one', () => {
    should(checkCallback(withoutIss, EXPECTED)).deepEqual({ kind: 'code', code: CODE });
  });
});

describe('checkCallback — an address that is not the callback says what it is', () => {
  const FLOW = {
    ...EXPECTED,
    redirectUri: 'https://ferretry.example.test/oauth/mcp-callback/0123456789abcdef',
    issuer: 'https://abcdproject.auth-host.example/auth/v1',
    serverUrl: 'https://mcp-site.example/mcp',
    authorizeUrl: 'https://abcdproject.auth-host.example/auth/v1/oauth/authorize?client_id=x',
  };
  const CONSENT = `https://mcp-site.example/oauth/consent?authorization_id=${CODE}`;
  const GENERIC = `That address is not the one this sign-in is waiting for. It starts with ${FLOW.redirectUri}.`;

  it('names the server’s own origin (its consent page) and says to finish there, never echoing the address', () => {
    const said = reason(checkCallback(CONSENT, FLOW));
    should(said).equal(
      'This is mcp-site.example’s page, not the address Ferretry waits for. Finish signing in there; when it says done, it sends you back to Ferretry by itself.',
    );
    should(said).not.containEql('authorization_id');
  });

  it('names the provider’s own page, by the authorize origin or the issuer origin', () => {
    should(
      reason(checkCallback(`https://abcdproject.auth-host.example/auth/v1/oauth/authorize?x=${CODE}`, FLOW)),
    ).match(/^This is abcdproject\.auth-host\.example’s page, not the address Ferretry waits for\./u);
    should(
      reason(checkCallback('https://login.issuer.example/x', { ...FLOW, issuer: 'https://login.issuer.example' })),
    ).match(/^This is login\.issuer\.example’s page/u);
  });

  it('recognises an origin exactly: another subdomain, scheme or port of a known site gets the generic refusal', () => {
    for (const pasted of [
      'https://www.mcp-site.example/login',
      'https://evil.mcp-site.example/login',
      'http://mcp-site.example/oauth/consent',
      'https://mcp-site.example:8443/oauth/consent',
      'https://auth-host.example/login',
      'https://other.auth-host.example/login',
    ])
      should(reason(checkCallback(pasted, FLOW))).equal(GENERIC);
  });

  it('never treats two unrelated sites under a shared suffix as one sign-in site, nor echoes the pasted host', () => {
    const shared = { ...FLOW, serverUrl: 'https://api.mcp-site.co.uk/mcp' };
    const said = reason(checkCallback('https://other-shop.co.uk/phish?x=1', shared));
    should(said).equal(GENERIC);
    should(said).not.containEql('other-shop');
    should(reason(checkCallback('https://mcp-site.co.uk/login', shared))).equal(GENERIC);
  });

  it('on a paste-way sign-in, says the page it ends on fails to load and is the one to paste', () => {
    const loopback = { ...FLOW, mode: 'paste' as const, redirectUri: 'http://localhost:49152/callback' };
    should(reason(checkCallback(CONSENT, loopback))).equal(
      'This is mcp-site.example’s page, not the address Ferretry waits for. Finish signing in there; the page it ends on will fail to load — paste that page’s address here.',
    );
  });

  it('keeps the strict check: Ferretry’s own callback without its per-provider segment is still refused', () => {
    const bare = `https://ferretry.example.test/oauth/mcp-callback?code=${CODE}&state=${FLOW.state}`;
    should(reason(checkCallback(bare, FLOW))).match(/not the one this sign-in is waiting for/u);
    should(
      reason(checkCallback(`https://elsewhere.example/oauth/mcp-callback/0123456789abcdef?code=${CODE}`, FLOW)),
    ).match(/not the one this sign-in is waiting for/u);
  });

  it('when the provider refuses the app address, names it and the button this sheet shows, in plain words', () => {
    const failed = `${FLOW.redirectUri}?error=unauthorized_client&state=${FLOW.state}`;
    should(reason(checkCallback(failed, FLOW))).equal(
      'abcdproject.auth-host.example does not let Ferretry sign in from this app address. Choose “Use the paste method instead” on this sheet to sign in through an address on this computer.',
    );
  });

  it('when the provider refuses the address on this computer too, points at no button the paste way lacks', () => {
    const loopback = { ...FLOW, mode: 'paste' as const, redirectUri: 'http://localhost:49152/callback' };
    const failed = `${loopback.redirectUri}?error=unauthorized_client&state=${FLOW.state}`;
    const said = reason(checkCallback(failed, loopback));
    should(said).equal(
      'abcdproject.auth-host.example does not let Ferretry sign in from an address on this computer either, so Ferretry cannot sign in to it.',
    );
    should(said).not.match(/paste method|localhost/iu);
  });
});

describe('checkCallback — the sentence follows the flow’s own mode, not the address’s host', () => {
  /** A PWA served on this computer (`bun run dev`, `vite preview`): app-address mode over a loopback address. */
  const LOCAL_PWA = {
    ...EXPECTED,
    mode: 'pwa' as const,
    redirectUri: 'http://localhost:4173/oauth/mcp-callback/0123456789abcdef',
  };
  const CONSENT = `https://mcp.example.net/oauth/consent?authorization_id=${CODE}`;

  it('on a PWA served on localhost, a refused app address still points at “Use the paste method instead”', () => {
    const failed = `${LOCAL_PWA.redirectUri}?error=unauthorized_client&state=${LOCAL_PWA.state}`;
    should(reason(checkCallback(failed, LOCAL_PWA))).equal(
      'auth.example.com does not let Ferretry sign in from this app address. Choose “Use the paste method instead” on this sheet to sign in through an address on this computer.',
    );
  });

  it('on a PWA served on localhost, a provider’s page says Ferretry sends you back by itself', () => {
    should(reason(checkCallback(CONSENT, LOCAL_PWA))).equal(
      'This is mcp.example.net’s page, not the address Ferretry waits for. Finish signing in there; when it says done, it sends you back to Ferretry by itself.',
    );
  });

  it('on a paste-way flow, the paste sentences hold whatever the address looks like', () => {
    const paste = { ...LOCAL_PWA, mode: 'paste' as const };
    const failed = `${paste.redirectUri}?error=unauthorized_client&state=${paste.state}`;
    should(reason(checkCallback(failed, paste))).match(/either, so Ferretry cannot sign in to it/u);
    should(reason(checkCallback(CONSENT, paste))).match(/paste that page’s address here/u);
  });
});
