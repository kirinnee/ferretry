import { describe, expect, test } from 'bun:test';
import { HttpChallengeProbe, probeAllowed } from '../../daemon/lib/probe-challenge.ts';
import { SignInReach } from '../../daemon/lib/reach.ts';
import type { McpOAuthHttp, McpOAuthHttpRequest, McpOAuthHttpResponse } from '../../daemon/lib/oauth/ports.ts';

const answer = (status: number, headers: Record<string, string> = {}): McpOAuthHttpResponse => ({
  status,
  header: name => headers[name.toLowerCase()],
  text: '',
});

class FakeHttp implements McpOAuthHttp {
  readonly requests: McpOAuthHttpRequest[] = [];
  /** The hosts the resolver answered while each request was in flight. */
  readonly during: (readonly string[])[] = [];
  constructor(
    private readonly reach: SignInReach,
    private readonly respond: (request: McpOAuthHttpRequest) => Promise<McpOAuthHttpResponse>,
  ) {}
  async request(request: McpOAuthHttpRequest): Promise<McpOAuthHttpResponse> {
    this.requests.push(request);
    this.during.push(this.reach.hosts());
    return await this.respond(request);
  }
}

const reachWithClock = (): SignInReach => new SignInReach({ now: () => 0 });
const probeFor = (reach: SignInReach, respond: FakeHttp['respond'], deadlineMs?: number) => {
  const http = new FakeHttp(reach, respond);
  return {
    http,
    probe: new HttpChallengeProbe({
      http,
      permit: url => reach.permit(url),
      after: (delayMs, fn) => {
        const timer = setTimeout(fn, delayMs);
        return () => clearTimeout(timer);
      },
      ...(deadlineMs === undefined ? {} : { deadlineMs }),
    }),
  };
};

describe('which typed addresses may be looked at', () => {
  test('https to a name, and loopback in either scheme; nothing else', () => {
    expect(probeAllowed('https://mcp.example.test/mcp')).toBe(true);
    expect(probeAllowed('http://localhost:8080/mcp')).toBe(true);
    expect(probeAllowed('http://127.0.0.1:9/mcp')).toBe(true);
    expect(probeAllowed('http://[::1]:9/mcp')).toBe(true);
    expect(probeAllowed('http://mcp.example.test/mcp')).toBe(false);
    expect(probeAllowed('ftp://mcp.example.test/mcp')).toBe(false);
  });

  test('a private, link-local or shared IP literal, credentials in the address and a fragment are refused', () => {
    for (const address of [
      'https://10.0.0.5/mcp',
      'https://192.168.1.2/mcp',
      'https://169.254.169.254/latest',
      'https://100.64.0.1/mcp',
      'https://[fd00::1]/mcp',
      'https://[::ffff:10.0.0.1]/mcp',
      'https://user:pw@mcp.example.test/mcp',
      'https://mcp.example.test/mcp#frag',
    ])
      expect(probeAllowed(address)).toBe(false);
  });
});

describe('the one look at a typed address', () => {
  test('a 401 says it signs in; so does a Bearer challenge on another status; a 200 does not', async () => {
    const url = 'https://mcp.example.test/mcp';
    for (const [response, expected] of [
      [answer(401), 'oauth'],
      [answer(403, { 'www-authenticate': 'Bearer realm="x"' }), 'oauth'],
      [answer(200), 'open'],
      [answer(404), 'open'],
    ] as const) {
      const { probe } = probeFor(reachWithClock(), async () => response);
      expect(await probe.challenge(url)).toBe(expected);
    }
  });

  test('sends one unauthenticated initialize: no Authorization, no cookie, one request', async () => {
    const { probe, http } = probeFor(reachWithClock(), async () => answer(401));
    await probe.challenge('https://mcp.example.test/mcp');

    expect(http.requests).toHaveLength(1);
    const request = http.requests[0] as McpOAuthHttpRequest;
    expect(request.method).toBe('POST');
    expect(
      Object.keys(request.headers ?? {})
        .map(name => name.toLowerCase())
        .sort(),
    ).toEqual(['accept', 'content-type']);
    expect(JSON.parse(request.body ?? '{}').method).toBe('initialize');
  });

  test('a refused address is never requested and answers unreachable', async () => {
    const { probe, http } = probeFor(reachWithClock(), async () => answer(401));
    expect(await probe.challenge('https://10.0.0.5/mcp')).toBe('unreachable');
    expect(await probe.challenge('http://mcp.example.test/mcp')).toBe('unreachable');
    expect(http.requests).toHaveLength(0);
  });

  test('a redirect is not followed: a 3xx is just an answer, and only the typed address is requested', async () => {
    const { probe, http } = probeFor(reachWithClock(), async () =>
      answer(302, { location: 'https://elsewhere.example.test/' }),
    );
    expect(await probe.challenge('https://mcp.example.test/mcp')).toBe('open');
    expect(http.requests.map(request => request.url)).toEqual(['https://mcp.example.test/mcp']);
  });

  test('the host is answerable only while the look runs: before, after, after a throw and after a timeout it is not', async () => {
    const url = 'https://mcp.example.test/mcp';
    const host = 'mcp.example.test';
    for (const respond of [
      async () => answer(401),
      async () => {
        throw new Error('ECONNRESET');
      },
      async () => await new Promise<McpOAuthHttpResponse>(() => undefined),
    ]) {
      const reach = reachWithClock();
      const { probe, http } = probeFor(reach, respond, 20);
      expect(reach.hosts()).not.toContain(host);
      const result = await probe.challenge(url);
      expect(http.during[0]).toContain(host);
      expect(reach.hosts()).not.toContain(host);
      expect(['oauth', 'unreachable']).toContain(result);
    }
  });

  test('a transport failure and a deadline both answer unreachable; two looks at one host each give it back once', async () => {
    const reach = reachWithClock();
    const { probe } = probeFor(reach, async () => await new Promise<McpOAuthHttpResponse>(() => undefined), 10);
    const [first, second] = await Promise.all([
      probe.challenge('https://mcp.example.test/a'),
      probe.challenge('https://mcp.example.test/b'),
    ]);
    expect([first, second]).toEqual(['unreachable', 'unreachable']);
    expect(reach.hosts()).toEqual([]);

    const release = reach.permit('https://x.example.test/');
    release();
    release();
    expect(reach.hosts()).toEqual([]);
  });
});
