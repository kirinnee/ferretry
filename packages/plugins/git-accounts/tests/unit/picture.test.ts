/**
 * A picture of a repository (`GitAccountsApi.picture`): the one read of raw bytes. The address is built here from checked parts, the token goes
 * to `api.github.com` alone, no redirect is followed, and nothing but a picture leaves.
 */
import { describe, expect, test } from 'bun:test';
import type { FetchPort } from '@ferretry/kernel/contract';
import { MAX_PICTURE_BYTES } from '@ferretry/std';
import type { GitFileRef } from '../../contract/index.ts';
import { FetchGithubHttp } from '../../daemon/adapters/github-http.ts';
import { GitAccountsService } from '../../daemon/lib/service.ts';
import { START_RULES } from '../../contract/index.ts';
import { breathe } from '../support/breathe.ts';

const TOKEN = 'ghu_FAKE_TOKEN_FOR_THE_TEST_0123456789';
const COMMIT = 'a'.repeat(40);
const SVG = '<svg width="4" height="4"/>';
const FILE: GitFileRef = { owner: 'octo', repo: 'hello', path: 'docs/a boat.svg', commit: COMMIT };

function world(answer: () => Response) {
  const seen: { readonly url: string; readonly init: RequestInit | undefined }[] = [];
  const network: FetchPort = {
    request: async (url, init) => {
      seen.push({ url: String(url), init });
      return answer();
    },
  };
  const heard: boolean[] = [];
  const service = new GitAccountsService(
    {
      find: async () => ({ id: 'github-1', provider: 'github' }),
      list: async () => [],
      token: async () => TOKEN,
    } as never,
    new FetchGithubHttp(network, breathe),
    {} as never,
    {} as never,
    () => undefined,
    async () => [],
    async () => ({}) as never,
    (_id, work) => work(),
    () => START_RULES,
  );
  service.watchSignIn((_id, refused) => heard.push(refused));
  return {
    seen,
    heard,
    settled: () => service.settled(),
    ask: (file: Partial<GitFileRef> = {}) => service.picture('github-1' as never, { ...FILE, ...file }),
  };
}

describe('a picture', () => {
  test('is read raw at one commit, its name encoded part by part, and says what its bytes are', async () => {
    const { ask, seen, heard } = world(() => new Response(SVG));
    const read = await ask();
    expect(read).toMatchObject({ kind: 'picture', type: 'image/svg+xml', width: 4, height: 4 });
    expect(read.kind === 'picture' && new TextDecoder().decode(read.bytes)).toBe(SVG);
    expect(seen.map(each => each.url)).toEqual([
      `https://api.github.com/repos/octo/hello/contents/docs/a%20boat.svg?ref=${COMMIT}`,
    ]);
    const headers = seen[0]?.init?.headers as Record<string, string>;
    expect(headers.accept).toBe('application/vnd.github.raw+json');
    expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.init?.redirect).toBe('manual');
    expect(heard).toEqual([false]);
  });

  test('any other file does not leave: a text with a picture’s name is only "unknown"', async () => {
    const { ask } = world(() => new Response('PASSWORD=made-up'));
    expect(await ask({ path: 'secrets.png' })).toEqual({ kind: 'unknown' });
  });

  test('the reading stops at the limit; exactly the limit is still read', async () => {
    const head = new TextEncoder().encode(SVG);
    const filled = (size: number): Uint8Array<ArrayBuffer> => {
      const bytes = new Uint8Array(size).fill(0x20);
      bytes.set(head);
      return bytes;
    };
    expect((await world(() => new Response(filled(MAX_PICTURE_BYTES))).ask()).kind).toBe('picture');
    let pulled = 0;
    const endless = new ReadableStream({
      pull(controller) {
        pulled += 1;
        controller.enqueue(filled(1024 * 1024));
      },
    });
    expect(await world(() => new Response(endless)).ask()).toEqual({ kind: 'too_large' });
    expect(pulled).toBeLessThan(10);
  });

  test('a file that holds the token is not passed on', async () => {
    const { ask } = world(() => new Response(`<svg><!-- ${TOKEN} --></svg>`));
    const failure = await ask().then(
      () => undefined,
      (error: unknown) => error as { status: number; message: string },
    );
    expect(failure?.status).toBe(502);
    expect(failure?.message).not.toContain(TOKEN);
  });

  test('GitHub’s other answers: none there, not allowed, trouble, and a redirect that is not followed', async () => {
    expect(await world(() => new Response('{}', { status: 404 })).ask()).toEqual({ kind: 'absent' });
    const refused = world(() => new Response('{}', { status: 401 }));
    await expect(refused.ask()).rejects.toMatchObject({ status: 403 });
    await refused.settled();
    expect(refused.heard).toEqual([true]);
    await expect(world(() => new Response('{}', { status: 500 })).ask()).rejects.toMatchObject({ status: 502 });
    const moved = world(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/x.png' } }));
    await expect(moved.ask()).rejects.toMatchObject({ status: 502 });
    expect(moved.seen).toHaveLength(1);
  });

  test('a name that is no plain file of that repository is refused before anything is sent', async () => {
    const { ask, seen } = world(() => new Response(SVG));
    for (const wrong of [
      { owner: '..' },
      { repo: 'a/b' },
      { path: '' },
      { path: '../x.png' },
      { path: 'a//b.png' },
      { path: 'a/./b.png' },
      { path: '/a.png' },
      { path: '\ud800.png' },
      { path: `${'a/'.repeat(2_100)}b.png` },
      { commit: 'main' },
      { commit: `${COMMIT}&x=1` },
    ])
      await expect(ask(wrong), JSON.stringify(wrong).slice(0, 60)).rejects.toMatchObject({ status: 403 });
    expect(seen).toEqual([]);
    // A name may hold anything a file's name may: it is one part of the path all the same.
    await ask({ path: 'a/what?ref=main#x..y%2e.svg' });
    expect(new URL(seen[0]?.url ?? '').search).toBe(`?ref=${COMMIT}`);
  });

  test('the reader itself takes no other address', async () => {
    const http = new FetchGithubHttp({ request: async () => new Response(SVG) }, breathe);
    for (const url of [
      `https://api.github.com/repos/o/r/contents/a.png`,
      `https://api.github.com/repos/o/r/contents/../actions/secrets?ref=${COMMIT}`,
      // Resolved, this one would be an ordinary file of another name.
      `https://api.github.com/repos/o/r/contents/a/../b.png?ref=${COMMIT}`,
      `https://api.github.com/repos/o/r/actions/secrets?ref=${COMMIT}`,
      `http://api.github.com/repos/o/r/contents/a.png?ref=${COMMIT}`,
      `https://evil.example/repos/o/r/contents/a.png?ref=${COMMIT}`,
    ])
      await expect(
        http.fileBytes({ url, bearer: TOKEN, maxBytes: 10, onApiStatus: () => undefined }),
        url,
      ).rejects.toThrow('allow-list');
  });
});
