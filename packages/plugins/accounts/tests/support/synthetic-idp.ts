import { randomBytes } from 'node:crypto';
import { totpCode } from '../../daemon/lib/totp.ts';

/**
 * A SYNTHETIC IDENTITY PROVIDER AND A SITE THAT SIGNS IN WITH IT (test-only; W-124). Two `Bun.serve` apps on loopback, which
 * a browser reaches as `idp.localhost` and `site.localhost` (Chrome resolves every `*.localhost` to loopback with no flag),
 * so the two have their own cookies, as a real provider and a real site do. Nothing here is a real provider: no real host, no
 * real credential, no network but loopback. The provider's host table that Accounts' detector reads is INJECTED by the test
 * (`providerHosts`), never faked in product code.
 *
 * The IdP: a password form, then a one-time code (TOTP), a session cookie, an account chooser at `/authorize`, an auth code
 * redirected back to the site. The site: a "Sign in with IdP" link, a callback that trades the code on the server side, a
 * session cookie and `/logout`. Every page shows who is signed in by name only; no page prints a password or a code.
 */

export const IDP_USERNAME = 'alice';
/** Synthetic: not a credential of anything. */
export const IDP_PASSWORD = 'synthetic-idp-password-UNIQUE-4812';
export const IDP_TOTP_SEED = 'JBSWY3DPEHPK3PXP';
export const IDP_TOTP_PARAMETERS = { algorithm: 'SHA1', digits: 6, period: 30 } as const;

export interface SyntheticIdp {
  /** `idp.localhost:<port>`: what a page's host reads, and a sign-in's login domain. */
  readonly idpHost: string;
  readonly siteHost: string;
  readonly idpUrl: (path?: string) => string;
  readonly siteUrl: (path?: string) => string;
  /** The code the IdP would accept now, for a test to compare against (never typed by it). */
  currentCode(): string;
  stop(): void;
}

const page = (title: string, body: string): Response =>
  new Response(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

const cookieOf = (request: Request, name: string): string | undefined =>
  request.headers
    .get('cookie')
    ?.split(/;\s*/u)
    .map(part => part.split('='))
    .find(([key]) => key === name)?.[1];

const redirect = (to: string, setCookie?: string): Response =>
  new Response(null, {
    status: 302,
    headers: { location: to, ...(setCookie === undefined ? {} : { 'set-cookie': setCookie }) },
  });

const form = async (request: Request): Promise<URLSearchParams> => new URLSearchParams(await request.text());

/**
 * Starts both apps. `bind` hands out the ports (a test passes `start => start(0)`: the system picks), so this file never
 * chooses a port of its own.
 */
export async function startSyntheticIdp(bind: <T>(start: (port: number) => T) => Promise<T>): Promise<SyntheticIdp> {
  const sessions = new Set<string>();
  const pending = new Set<string>();
  const codes = new Map<string, string>();
  const siteSessions = new Set<string>();
  const token = (): string => randomBytes(12).toString('hex');
  const codeNow = (): string => totpCode(IDP_TOTP_SEED, IDP_TOTP_PARAMETERS, Date.now()) as string;
  const accepts = (code: string): boolean =>
    [-30_000, 0, 30_000].some(skew => totpCode(IDP_TOTP_SEED, IDP_TOTP_PARAMETERS, Date.now() + skew) === code);

  let idpPort = 0;
  let sitePort = 0;
  const idpOrigin = (): string => `http://idp.localhost:${String(idpPort)}`;
  const siteOrigin = (): string => `http://site.localhost:${String(sitePort)}`;

  const idp = await bind(port =>
    Bun.serve({
      port,
      hostname: '127.0.0.1',
      fetch: async request => {
        const url = new URL(request.url);
        const signedIn = sessions.has(cookieOf(request, 'idp_sid') ?? '');
        const next = url.searchParams.get('next') ?? '/home';
        if (url.pathname === '/username-link') return page('IdP project', '<a href="/choose">alice/x</a>');
        if (url.pathname === '/verify')
          return page('IdP verification', '<h1>Verify it is you</h1><p>Use your passkey</p>');
        if (url.pathname === '/authorize-prefix')
          return page(
            'Choose an account',
            '<h1>Choose an account</h1><form action="/choose"><button>Continue as alice-other</button></form>',
          );
        if (url.pathname === '/authorize/profile') return redirect('/username-link');
        if (url.pathname === '/authorize/escape') return redirect(`${siteOrigin()}/escaped`);
        if (url.pathname === '/login' && request.method === 'GET')
          return page(
            'IdP sign in',
            `<form method="post" action="/login?next=${encodeURIComponent(next)}"><label>Username <input id="username" name="username" autocomplete="username"></label><label>Password <input id="password" name="password" type="password" autocomplete="current-password"></label><button id="submit" type="submit">Sign in</button></form>`,
          );
        if (url.pathname === '/login') {
          const body = await form(request);
          if (body.get('username') !== IDP_USERNAME || body.get('password') !== IDP_PASSWORD)
            return page('IdP sign in', '<p id="status">That did not work.</p>');
          const id = token();
          pending.add(id);
          return redirect(`/totp?next=${encodeURIComponent(next)}`, `idp_pending=${id}; Path=/; HttpOnly`);
        }
        if (url.pathname === '/totp' && request.method === 'GET')
          return page(
            'IdP code',
            `<form method="post" action="/totp?next=${encodeURIComponent(next)}"><label>Code <input id="code" name="code" autocomplete="one-time-code"></label><button id="submit" type="submit">Verify</button></form>`,
          );
        if (url.pathname === '/totp') {
          const body = await form(request);
          const waiting = cookieOf(request, 'idp_pending') ?? '';
          if (!pending.has(waiting) || !accepts(body.get('code') ?? ''))
            return page('IdP code', '<p id="status">That code did not work.</p>');
          pending.delete(waiting);
          const id = token();
          sessions.add(id);
          return redirect(next, `idp_sid=${id}; Path=/; HttpOnly`);
        }
        if (url.pathname === '/home')
          return page(
            'IdP home',
            signedIn ? '<p id="status">IdP: signed in as alice</p>' : '<p id="status">IdP: signed out</p>',
          );
        if (url.pathname === '/authorize') {
          if (!signedIn) return redirect(`/login?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`);
          const hidden = ['redirect_uri', 'state']
            .map(
              key =>
                `<input type="hidden" name="${key}" value="${encodeURIComponent(url.searchParams.get(key) ?? '')}">`,
            )
            .join('');
          return page(
            'IdP choose an account',
            `<form method="post" action="/choose">${hidden}<button id="choose-alice" name="account" value="alice">Continue as alice</button></form>`,
          );
        }
        if (url.pathname === '/choose') {
          const body = await form(request);
          if (!signedIn || body.get('account') !== IDP_USERNAME) return new Response('no', { status: 403 });
          const code = token();
          codes.set(code, IDP_USERNAME);
          const back = new URL(decodeURIComponent(body.get('redirect_uri') ?? ''));
          back.searchParams.set('code', code);
          back.searchParams.set('state', decodeURIComponent(body.get('state') ?? ''));
          return redirect(back.toString());
        }
        if (url.pathname === '/token') {
          const account = codes.get(url.searchParams.get('code') ?? '');
          codes.delete(url.searchParams.get('code') ?? '');
          return Response.json(account === undefined ? { error: 'bad_code' } : { account });
        }
        if (url.pathname === '/logout') return redirect('/home', 'idp_sid=; Path=/; Max-Age=0');
        return new Response('not found', { status: 404 });
      },
    }),
  );
  idpPort = idp.port as number;

  const site = await bind(port =>
    Bun.serve({
      port,
      hostname: '127.0.0.1',
      fetch: async request => {
        const url = new URL(request.url);
        const signedIn = siteSessions.has(cookieOf(request, 'site_sid') ?? '');
        if (url.pathname === '/signed-in-provider-link')
          return page(
            'Site signed in',
            `<p>Site: signed in as alice. Manage your passkeys in settings.</p><a href="${idpOrigin()}/logout">Star us on GitHub</a>`,
          );
        if (url.pathname === '/provider-profile') return redirect(`${idpOrigin()}/username-link`);
        if (url.pathname === '/verify') return redirect(`${idpOrigin()}/verify`);
        if (url.pathname === '/prefix') return redirect(`${idpOrigin()}/authorize-prefix`);
        if (url.pathname === '/escaped')
          return page('Unexpected login', '<input type="password" id="password"><button>Sign in</button>');
        if (url.pathname === '/wrong-destination' || url.pathname === '/wrong-path')
          return page(
            'Site sign in',
            `<a href="${idpOrigin()}/${url.pathname === '/wrong-path' ? 'authorize/profile' : 'authorize/escape'}">Sign in with IdP</a>`,
          );
        if (url.pathname === '/hijacked')
          return page(
            'Site sign in',
            `<a href="${idpOrigin()}/authorize" onclick="event.preventDefault(); location.href='/escaped'">Sign in with IdP</a>`,
          );
        if (url.pathname === '/')
          return page(
            'Site',
            signedIn
              ? '<p id="status">Site: signed in as alice</p><a id="logout" href="/logout">Sign out</a>'
              : `<p id="status">Site: signed out</p><a id="signin" href="${idpOrigin()}/authorize?client_id=site&redirect_uri=${encodeURIComponent(`${siteOrigin()}/callback`)}&state=s1">Sign in with IdP</a>`,
          );
        if (url.pathname === '/callback') {
          const answer = (await (
            await fetch(
              `http://127.0.0.1:${String(idpPort)}/token?code=${encodeURIComponent(url.searchParams.get('code') ?? '')}`,
            )
          ).json()) as { account?: string };
          if (answer.account !== IDP_USERNAME) return page('Site', '<p id="status">Site: sign-in failed</p>');
          const id = token();
          siteSessions.add(id);
          return redirect('/', `site_sid=${id}; Path=/; HttpOnly`);
        }
        if (url.pathname === '/logout') return redirect('/', 'site_sid=; Path=/; Max-Age=0');
        return new Response('not found', { status: 404 });
      },
    }),
  );
  sitePort = site.port as number;

  return {
    idpHost: `idp.localhost:${String(idpPort)}`,
    siteHost: `site.localhost:${String(sitePort)}`,
    idpUrl: (path = '/') => `${idpOrigin()}${path}`,
    siteUrl: (path = '/') => `${siteOrigin()}${path}`,
    currentCode: codeNow,
    stop: () => {
      idp.stop(true);
      site.stop(true);
    },
  };
}
