/** A scripted GitHub for the device flow: answers what `github.com` and `api.github.com` would, and records every call. */
export const FAKE_TOKEN = 'gho_FAKE_TOKEN_0123456789abcdefABCDEF';
export const FAKE_DEVICE_CODE = 'dev-code-FAKE-0123456789abcdef';
export const FAKE_USER_CODE = 'WDJB-MJHT';

export interface Seen {
  readonly method: string;
  readonly url: string;
  readonly authorization?: string;
  readonly body: string;
}

export class FakeGithub {
  readonly seen: Seen[] = [];
  /** What the next token polls answer, in order; the last one repeats. */
  tokenAnswers: Array<Record<string, unknown>> = [{ error: 'authorization_pending' }];
  user: Record<string, unknown> = {
    id: 4242,
    login: 'octo-fake',
    name: 'Octo Fake',
    avatar_url: 'https://avatars.example/u/4242',
  };
  userStatus = 200;
  /** What `X-OAuth-Scopes` says on every API answer; `null` sends none (a fine-grained token). */
  scopesHeader: string | null = 'read:user, user:email';
  /** When set, `/reflect` answers a body, a key and an ETag that echo the bearer (a hostile or broken provider). */
  reflect = false;
  /** What a job's log blob answers. */
  logText = '##[group]Run tests\nfailing\n##[endgroup]\n';
  deviceInterval = 5;
  deviceExpiresIn = 900;
  verificationUri = 'https://github.com/login/device';
  /** Statuses answered to DELETE of a key, by path. Default 204. */
  deleteStatus = new Map<string, number>();
  /** When set, the device-code request is refused with a 500 (GitHub down, or an answer that is not a device grant). */
  deviceFails = false;
  /** Paths whose DELETE never answers (the network fails). */
  deleteThrows = new Set<string>();
  /** When set, every answer carries a `Retry-After` of this text (a secondary limit asking a caller to wait). */
  retryAfter: string | undefined = undefined;
  /** What `/user/repos` answers (one page); undefined = the catch-all answer. */
  repos: unknown[] | undefined = undefined;
  /** What a GET of a repository's things answers, by path; one that is not here gets the catch-all. */
  readonly things = new Map<string, unknown>();
  #polls = 0;

  readonly fetch = async (url: URL, init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === 'string' ? init.body : '';
    const headers = new Headers(init?.headers);
    this.seen.push({
      method: init?.method ?? 'GET',
      url: url.toString(),
      ...(headers.get('authorization') === null ? {} : { authorization: headers.get('authorization') as string }),
      body,
    });
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), {
        status,
        headers: {
          'content-type': 'application/json',
          ...(this.scopesHeader === null ? {} : { 'x-oauth-scopes': this.scopesHeader }),
          etag: 'W/"abc123"',
          link: '<https://api.github.com/x?page=2>; rel="next"',
          'x-ratelimit-remaining': '4999',
          'x-ratelimit-reset': '1790000000',
          'set-cookie': 'session=SHOULD-NEVER-PASS',
          ...(this.retryAfter === undefined ? {} : { 'retry-after': this.retryAfter }),
        },
      });
    if (
      url.host === 'api.github.com' &&
      headers.get('if-none-match') === 'W/"abc123"' &&
      init?.method === 'GET' &&
      url.pathname !== '/user'
    )
      return new Response(null, { status: 304, headers: { etag: 'W/"abc123"', 'x-ratelimit-remaining': '4998' } });
    if (url.host === 'github.com' && url.pathname === '/login/device/code' && this.deviceFails)
      return json({ message: 'unavailable' }, 500);
    if (url.host === 'github.com' && url.pathname === '/login/device/code')
      return json({
        device_code: FAKE_DEVICE_CODE,
        user_code: FAKE_USER_CODE,
        verification_uri: this.verificationUri,
        expires_in: this.deviceExpiresIn,
        interval: this.deviceInterval,
      });
    if (url.host === 'github.com' && url.pathname === '/login/oauth/access_token') {
      const answer = this.tokenAnswers[Math.min(this.#polls, this.tokenAnswers.length - 1)] as Record<string, unknown>;
      this.#polls += 1;
      return json(answer);
    }
    if (this.reflect && url.host === 'api.github.com' && url.pathname === '/reflect') {
      const bearer = headers.get('authorization') ?? '';
      const raw = bearer.replace(/^Bearer /u, '');
      return new Response(
        JSON.stringify({
          message: `Bad credentials: ${bearer}`,
          nested: { list: [`ok`, encodeURIComponent(raw), Buffer.from(raw).toString('base64')] },
          [`key-${raw}`]: 1,
          number: 5,
        }),
        { status: 401, headers: { 'content-type': 'application/json', etag: `W/"${raw}"`, link: `<${raw}>` } },
      );
    }
    if (this.reflect && url.host === 'api.github.com' && url.pathname === '/html')
      return new Response(`<p>${headers.get('authorization')}</p>`, { headers: { 'content-type': 'text/html' } });
    // The repository list: plain arrays with no next page, when a test sets them.
    if (url.host === 'api.github.com' && url.pathname === '/user/repos' && this.repos !== undefined)
      return new Response(JSON.stringify(this.repos), { headers: { 'content-type': 'application/json' } });
    if (url.host === 'api.github.com' && url.pathname === '/user/orgs' && this.repos !== undefined)
      return new Response('[]', { headers: { 'content-type': 'application/json' } });
    if (url.host === 'api.github.com' && url.pathname === '/user' && init?.method !== 'DELETE')
      return json(this.user, this.userStatus);
    if (url.host === 'api.github.com' && init?.method === 'DELETE' && this.deleteThrows.has(url.pathname))
      throw new Error('network down');
    if (url.host === 'api.github.com' && init?.method === 'DELETE')
      return new Response(null, { status: this.deleteStatus.get(url.pathname) ?? 204 });
    // A job's log (P4): the logs endpoint answers 302 to a signed blob address, which answers the text.
    if (url.host === 'api.github.com' && /^\/repos\/[^/]+\/[^/]+\/actions\/jobs\/([0-9]+)\/logs$/u.test(url.pathname)) {
      const job = url.pathname.split('/')[6] as string;
      if (job === '404' || job === '403' || job === '500') return json({ message: 'no' }, Number(job));
      return new Response(null, {
        status: 302,
        headers: { location: `https://productionresultssa1.blob.core.windows.net/logs/${job}?sig=s` },
      });
    }
    if (url.host === 'productionresultssa1.blob.core.windows.net') return new Response(this.logText);
    if (url.host === 'api.github.com' && this.things.has(url.pathname)) {
      const thing = this.things.get(url.pathname);
      return thing === null ? json({ message: 'Not Found' }, 404) : json(thing);
    }
    if (url.host === 'api.github.com') return json({ ok: true, path: url.pathname });
    return new Response('not found', { status: 404 });
  };

  get tokenPolls(): number {
    return this.#polls;
  }
  calls(host: string, path: string): Seen[] {
    return this.seen.filter(call => new URL(call.url).host === host && new URL(call.url).pathname === path);
  }
}
