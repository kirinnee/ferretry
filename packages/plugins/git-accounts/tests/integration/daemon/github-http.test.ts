/**
 * The GitHub HTTP adapter over a REAL outbound fetch: the only fake is the address. The kernel's fetch port sends a
 * `github.com` URL to a loopback server this file owns, so the request is a real HTTP exchange (headers, body, a body
 * that streams, a redirect that is not followed) and the allow-list, the size bound and the echo mask are judged on what
 * actually crossed the socket.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { FetchPort } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { FetchGithubHttp } from '../../../daemon/adapters/github-http.ts';
import { breathe } from '../../support/breathe.ts';

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: string;
}

let server: ReturnType<typeof Bun.serve>;
let seen: Seen[] = [];
let answer: (request: Request) => Response | Promise<Response> = () => new Response('{}');
let reached: string[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      seen.push({
        method: request.method,
        path: url.pathname + url.search,
        headers: request.headers,
        body: await request.text(),
      });
      return await answer(request);
    },
  });
});
afterAll(() => server.stop(true));

/** Sends whatever host the adapter asked for to the loopback server, and remembers which host it was. */
const loopback: FetchPort = {
  request: async (url, init) => {
    const target = new URL(url);
    reached.push(target.host);
    return await fetch(`http://127.0.0.1:${server.port}${target.pathname}${target.search}`, init);
  },
};
let pauses = 0;
const http = new FetchGithubHttp(loopback, async () => {
  pauses += 1;
  await breathe();
});
const reset = (next: typeof answer = () => new Response('{}')) => {
  seen = [];
  reached = [];
  answer = next;
};
/** The ApiError a request is refused with; a request that resolves instead fails the test. */
const refusal = async (pending: Promise<unknown>): Promise<ApiError> => {
  try {
    await pending;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('the request was expected to be refused');
};
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { ...init, headers: { 'content-type': 'application/json', ...init.headers } });

describe('a request that is inside the allow-list', () => {
  test('sends the fixed headers, a bearer and a conditional, and returns the status, the JSON and the headers it keeps', async () => {
    reset(() =>
      json(
        { login: 'octo' },
        {
          status: 200,
          headers: {
            etag: 'W/"abc"',
            link: '<https://api.github.com/user/repos?page=2>; rel="next"',
            'x-ratelimit-remaining': '4999',
            'x-ratelimit-reset': '1700000000',
            'retry-after': '30',
            'x-oauth-scopes': 'repo, read:org',
            'set-cookie': 'secret=1',
          },
        },
      ),
    );
    const got = await http.request({
      method: 'GET',
      url: 'https://api.github.com/user/repos?per_page=100&page=1',
      bearer: 'ghu_realbearer1234567890',
      ifNoneMatch: 'W/"old"',
    });
    expect(got).toEqual({
      status: 200,
      body: { login: 'octo' },
      headers: {
        etag: 'W/"abc"',
        link: '<https://api.github.com/user/repos?page=2>; rel="next"',
        rateLimitRemaining: '4999',
        rateLimitReset: '1700000000',
        retryAfter: '30',
        oauthScopes: 'repo, read:org',
      },
    });
    expect(reached).toEqual(['api.github.com']);
    const [only] = seen;
    expect(only?.method).toBe('GET');
    expect(only?.path).toBe('/user/repos?per_page=100&page=1');
    expect(only?.headers.get('authorization')).toBe('Bearer ghu_realbearer1234567890');
    expect(only?.headers.get('if-none-match')).toBe('W/"old"');
    expect(only?.headers.get('user-agent')).toBe('ferretry-git-accounts');
    expect(only?.headers.get('x-github-api-version')).toBe('2022-11-28');
    expect(only?.headers.get('accept')).toBe('application/json');
    expect(only?.body).toBe('');
  });

  test('a device-flow form is sent url-encoded to github.com with no authorization header', async () => {
    reset(() => json({ device_code: 'dc', user_code: 'ABCD-1234' }));
    const got = await http.request({
      method: 'POST',
      url: 'https://github.com/login/device/code',
      form: { client_id: 'cid', scope: 'repo read:org' },
    });
    expect(got.body).toEqual({ device_code: 'dc', user_code: 'ABCD-1234' });
    expect(got.headers).toEqual({});
    expect(reached).toEqual(['github.com']);
    expect(seen[0]?.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(seen[0]?.headers.get('authorization')).toBeNull();
    expect(seen[0]?.body).toBe('client_id=cid&scope=repo+read%3Aorg');
  });

  test('a JSON body is sent as JSON', async () => {
    reset(() => json({ id: 1 }, { status: 201 }));
    const got = await http.request({
      method: 'POST',
      url: 'https://api.github.com/user/keys',
      bearer: 'ghu_realbearer1234567890',
      json: { title: 'laptop', key: 'ssh-ed25519 AAAA' },
    });
    expect(got.status).toBe(201);
    expect(seen[0]?.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ title: 'laptop', key: 'ssh-ed25519 AAAA' });
  });

  test('an empty answer has no body and a redirect is handed back, never followed', async () => {
    reset(() => new Response(null, { status: 204 }));
    const empty = await http.request({ method: 'DELETE', url: 'https://api.github.com/user/keys/9' });
    expect(empty).toEqual({ status: 204, body: undefined, headers: {} });
    reset(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }));
    const moved = await http.request({ method: 'GET', url: 'https://api.github.com/repos/o/r' });
    expect(moved.status).toBe(302);
    expect(seen).toHaveLength(1);
  });

  test('a body that is not JSON is dropped to null, and a header too long to trust is left out', async () => {
    reset(() => new Response('<html>nope</html>', { headers: { etag: 'e'.repeat(3000), link: 'plain' } }));
    const got = await http.request({ method: 'GET', url: 'https://api.github.com/zen' });
    expect(got.body).toBeNull();
    expect(got.headers).toEqual({ link: 'plain' });
  });
});

describe('a request that carried a token never gets it echoed back', () => {
  test('a string holding the bearer, in a value, a key or a header, is replaced whole', async () => {
    const bearer = 'ghu_secretsecretsecret1234';
    reset(() =>
      json(
        { message: `bad credentials ${bearer}`, [`key-${bearer}`]: 1, fine: 'ok', nested: [`Bearer ${bearer}`] },
        { headers: { link: `<https://api.github.com/x?t=${bearer}>` } },
      ),
    );
    const got = await http.request({ method: 'GET', url: 'https://api.github.com/user', bearer });
    expect(JSON.stringify(got)).not.toContain(bearer);
    expect(got.body).toEqual({ message: '[redacted]', '[redacted]': 1, fine: 'ok', nested: ['[redacted]'] });
    expect(got.headers.link).toBe('[redacted]');
  });

  test('a file of 200,000 characters is passed on whole; one that holds the bearer is not', async () => {
    const lines = Array.from(
      { length: 5000 },
      (_, at) => `Bed ${String(at)}: water at ${String(at % 24)}:00, see [the plan](${String(at)}.md)`,
    );
    const file = (text: string) => ({
      type: 'file',
      encoding: 'base64',
      content: Buffer.from(text).toString('base64'),
    });
    const read = async (text: string): Promise<unknown> => {
      reset(() => json(file(text)));
      const url = 'https://api.github.com/repos/octo/demo/contents/docs/beds.md';
      return (await http.request({ method: 'GET', url, bearer: 'gho_FAKE_BEARER_0123456789' })).body;
    };
    const long = lines.join('\n');
    expect(long.length).toBeGreaterThan(200_000);
    pauses = 0;
    expect(await read(long)).toEqual(file(long));
    expect(pauses, 'the daemon gets its turn between two windows').toBeGreaterThan(10);
    expect(await read(`${long}\ngho_FAKE_BEARER_0123456789`)).toEqual({ ...file(long), content: '[redacted]' });
  });

  test('a file whose base64 has a wrong last letter, and one that is no text, are passed on; with the bearer in it neither is', async () => {
    const bearer = 'gho_FAKE_BEARER_0123456789';
    const read = async (content: string): Promise<unknown> => {
      reset(() => json({ type: 'file', encoding: 'base64', content }));
      const url = 'https://api.github.com/repos/octo/demo/contents/docs/beds.bin';
      return (await http.request({ method: 'GET', url, bearer })).body;
    };
    const picture = (more = ''): string => Buffer.from([0x89, 0xff, 0x00, ...Buffer.from(more)]).toString('base64');
    // 'QR==' reads as 'A', which is written 'QQ=='.
    for (const content of ['QR==', picture()])
      expect(await read(content)).toEqual({ type: 'file', encoding: 'base64', content });
    for (const content of [`QR==${bearer}`, picture(` ${bearer} `)])
      expect(await read(content)).toEqual({ type: 'file', encoding: 'base64', content: '[redacted]' });
  });

  test('an answer too deep to check is refused, not passed on unchecked', async () => {
    reset(() => new Response(`${'['.repeat(200)}${']'.repeat(200)}`));
    const failure = await refusal(
      http.request({ method: 'GET', url: 'https://api.github.com/user', bearer: 'ghu_realbearer1234567890' }),
    );
    expect(failure.status).toBe(502);
    expect(failure.message).toContain('too complex');
  });

  test('without a bearer the same deep answer is just parsed', async () => {
    reset(() => new Response(`${'['.repeat(200)}${']'.repeat(200)}`));
    const got = await http.request({ method: 'GET', url: 'https://api.github.com/user' });
    expect(Array.isArray(got.body)).toBe(true);
  });
});

describe('a request outside the allow-list is refused before anything is sent', () => {
  const refused: Array<[string, string]> = [
    ['plain http', 'http://api.github.com/user'],
    ['another host', 'https://evil.example/user'],
    ['a look-alike host', 'https://api.github.com.evil.example/user'],
    ['a device-flow path that is not one', 'https://github.com/login/other'],
    ['a query on the device flow', 'https://github.com/login/device/code?x=1'],
    ['the github.com site itself', 'https://github.com/user'],
    ['a dot-dot inside a path segment', 'https://api.github.com/repos/a..b/pulls'],
    ['an empty path segment', 'https://api.github.com/repos//o'],
    ['a query longer than a page needs', `https://api.github.com/user?q=${'a'.repeat(1100)}`],
    ['a query with a bracket', 'https://api.github.com/user?q=[x]'],
  ];
  for (const [name, url] of refused) {
    test(name, async () => {
      reset();
      await expect(http.request({ method: 'GET', url })).rejects.toThrow('outside the GitHub allow-list');
      expect(seen).toEqual([]);
      expect(reached).toEqual([]);
    });
  }
});

describe('the one PUT is a pull request’s merge', () => {
  for (const url of [
    'https://api.github.com/user/keys',
    'https://api.github.com/repos/acme/app/pulls/12/merge/extra',
    'https://api.github.com/repos/acme/app/merges',
  ]) {
    test(`a PUT to ${url} is refused before anything is sent`, async () => {
      reset();
      await expect(http.request({ method: 'PUT', url, bearer: 'ghu_realbearer1234567890', json: {} })).rejects.toThrow(
        'a PUT outside the pull request merge',
      );
      expect(seen).toEqual([]);
      expect(reached).toEqual([]);
    });
  }
  test('a PUT to the merge path crosses the socket as a PUT with its body', async () => {
    reset();
    await http.request({
      method: 'PUT',
      url: 'https://api.github.com/repos/acme/app/pulls/12/merge',
      bearer: 'ghu_realbearer1234567890',
      json: { merge_method: 'squash' },
    });
    expect(seen.map(each => [each.method, each.path, each.body])).toEqual([
      ['PUT', '/repos/acme/app/pulls/12/merge', JSON.stringify({ merge_method: 'squash' })],
    ]);
  });
});

describe('a transport that fails says only its KIND', () => {
  const failing = (error: unknown) => new FetchGithubHttp({ request: async () => Promise.reject(error) }, breathe);
  const failure = async (error: unknown) =>
    await refusal(
      failing(error).request({ method: 'GET', url: 'https://api.github.com/user', bearer: 'ghu_realbearer1234567890' }),
    );

  test('a timeout, an abort, a DNS code and anything else', async () => {
    const timeout = new Error('the secret address https://api.github.com/user?token=x');
    timeout.name = 'TimeoutError';
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    const dns = Object.assign(new Error('getaddrinfo ENOTFOUND api.github.com'), { code: 'ENOTFOUND' });
    const weird = Object.assign(new Error('x'), { code: 'not a code!' });
    expect((await failure(timeout)).message).toBe('GitHub could not be reached (TIMEOUT)');
    expect((await failure(abort)).message).toBe('GitHub could not be reached (TIMEOUT)');
    expect((await failure(dns)).message).toBe('GitHub could not be reached (ENOTFOUND)');
    expect((await failure(weird)).message).toBe('GitHub could not be reached (UNKNOWN)');
    expect((await failure('a string')).message).toBe('GitHub could not be reached (UNKNOWN)');
    expect((await failure(null)).message).toBe('GitHub could not be reached (UNKNOWN)');
    const caught = await failure(dns);
    expect(caught).toBeInstanceOf(ApiError);
    expect(caught.status).toBe(502);
    expect(caught.message).not.toContain('api.github.com');
  });
});

describe('an answer that is too big', () => {
  test('is cut off and refused rather than buffered', async () => {
    reset(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              const chunk = new Uint8Array(1024 * 1024).fill(0x61);
              for (let each = 0; each < 5; each += 1) controller.enqueue(chunk);
              controller.close();
            },
          }),
        ),
    );
    const failure = await refusal(http.request({ method: 'GET', url: 'https://api.github.com/repos/o/r/pulls' }));
    expect(failure.message).toContain('too much data');
  });

  test('a response with no body at all reads as empty', async () => {
    const bodiless = new FetchGithubHttp(
      {
        request: async () => ({ status: 200, body: null, headers: new Headers() }) as Response,
      },
      breathe,
    );
    expect(await bodiless.request({ method: 'GET', url: 'https://api.github.com/zen' })).toEqual({
      status: 200,
      body: undefined,
      headers: {},
    });
  });
});

describe('the status of an api.github.com answer is reported when its headers arrive', () => {
  test('before the body is read, so a body that breaks still leaves the status said once', async () => {
    reset(
      () =>
        new Response(
          new ReadableStream({
            start: controller => {
              controller.enqueue(new TextEncoder().encode('{"message":'));
              setTimeout(() => controller.error(new Error('reset')), 20);
            },
          }),
          { status: 401 },
        ),
    );
    const said: number[] = [];
    await expect(
      http.request({
        method: 'GET',
        url: 'https://api.github.com/user',
        bearer: 'ghu_FAKE',
        onApiStatus: status => said.push(status),
      }),
    ).rejects.toBeDefined();
    expect(said).toEqual([401]);
  });

  test('once for an ordinary answer, and not at all when the request never reached GitHub', async () => {
    reset(() => new Response('{}', { status: 200 }));
    const said: number[] = [];
    await http.request({ method: 'GET', url: 'https://api.github.com/user', onApiStatus: s => said.push(s) });
    expect(said).toEqual([200]);
    const down = new FetchGithubHttp(
      {
        request: async () => {
          throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
        },
      },
      breathe,
    );
    await refusal(down.request({ method: 'GET', url: 'https://api.github.com/user', onApiStatus: s => said.push(s) }));
    expect(said).toEqual([200]);
  });
});
