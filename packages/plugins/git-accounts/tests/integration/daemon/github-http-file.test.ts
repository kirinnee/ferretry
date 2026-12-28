/**
 * One file as raw bytes over a REAL outbound fetch: the only fake is the address, as in `github-http.test.ts`. What is sent, where the reading
 * stops and what a broken line says are judged on what crossed the socket.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { FetchGithubHttp } from '../../../daemon/adapters/github-http.ts';
import { breathe } from '../../support/breathe.ts';

const TOKEN = 'ghu_FAKE_TOKEN_FOR_THE_TEST_0123456789';
const PATH = `/repos/octo/hello/contents/docs/a%20boat.png?ref=${'a'.repeat(40)}`;
const URL_OF_FILE = `https://api.github.com${PATH}`;

let server: ReturnType<typeof Bun.serve>;
let answer: () => Response = () => new Response('');
const seen: { readonly path: string; readonly headers: Headers }[] = [];
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request => {
      const url = new URL(request.url);
      seen.push({ path: url.pathname + url.search, headers: new Headers(request.headers) });
      return answer();
    },
  });
});
afterAll(() => server.stop(true));

const http = new FetchGithubHttp(
  {
    request: async (url, init) => {
      const target = new URL(url);
      return await fetch(`http://127.0.0.1:${server.port}${target.pathname}${target.search}`, init);
    },
  },
  breathe,
);
const read = async (next: () => Response, maxBytes = 1_000) => {
  answer = next;
  seen.length = 0;
  const statuses: number[] = [];
  const got = await http.fileBytes({
    url: URL_OF_FILE,
    bearer: TOKEN,
    maxBytes,
    onApiStatus: status => statuses.push(status),
  });
  return { got, statuses };
};

describe('one file of a repository, as raw bytes', () => {
  test('is asked for by its own address with the token, and arrives byte for byte', async () => {
    const bytes = Uint8Array.from({ length: 1_000 }, (_, index) => index % 256);
    const { got, statuses } = await read(() => new Response(bytes));
    expect(got).toEqual({ status: 200, bytes });
    expect(statuses).toEqual([200]);
    expect(seen[0]?.path).toBe(PATH);
    expect(seen[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.get('accept')).toBe('application/vnd.github.raw+json');
    expect((await read(() => new Response(null))).got).toEqual({ status: 200, bytes: new Uint8Array(0) });
  });

  test('one byte over the limit is no file, and another answer is only its number', async () => {
    expect((await read(() => new Response(new Uint8Array(1_001)))).got).toEqual({ status: 200 });
    const away = await read(() => new Response('{}', { status: 302, headers: { location: 'http://127.0.0.1:1/x' } }));
    expect(away).toEqual({ got: { status: 302 }, statuses: [302] });
    expect(seen, 'a redirect is not followed').toHaveLength(1);
  });

  test('a file that holds the token is refused, without the token in the words', async () => {
    const refused = read(() => new Response(`\u0000${TOKEN}\u0000`));
    await expect(refused).rejects.toMatchObject({
      status: 502,
      message: 'GitHub answered with something that is not passed on',
    });
  });

  test('a line that breaks before the answer or within the file is said as one that cannot be reached', async () => {
    const broken = new FetchGithubHttp(
      {
        request: async () => await fetch('http://127.0.0.1:1/'),
      },
      breathe,
    );
    const ask = { url: URL_OF_FILE, bearer: TOKEN, maxBytes: 1_000, onApiStatus: () => undefined };
    await expect(broken.fileBytes(ask)).rejects.toMatchObject({ status: 502 });
    const within = new FetchGithubHttp(
      {
        request: async () =>
          new Response(
            new ReadableStream({
              pull: controller => controller.error(new Error('the line broke')),
            }),
          ),
      },
      breathe,
    );
    await expect(within.fileBytes(ask)).rejects.toMatchObject({
      status: 502,
      message: 'GitHub could not be reached (UNKNOWN)',
    });
  });

  test('no other address is asked, whatever the caller built', async () => {
    seen.length = 0;
    for (const url of [
      `https://evil.example${PATH}`,
      `https://api.github.com/repos/octo/hello/contents/docs/../a.png?ref=${'a'.repeat(40)}`,
      'https://api.github.com/repos/octo/hello/contents/a.png?ref=main',
      `https://api.github.com/repos/octo/hello/actions/secrets?ref=${'a'.repeat(40)}`,
    ])
      await expect(
        http.fileBytes({ url, bearer: TOKEN, maxBytes: 1, onApiStatus: () => undefined }),
        url,
      ).rejects.toThrow('allow-list');
    expect(seen).toEqual([]);
  });
});
