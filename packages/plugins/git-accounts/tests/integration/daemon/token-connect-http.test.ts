/**
 * Connecting with a token through the REAL GitHub HTTP adapter over a loopback server: the typed token must cross the
 * socket exactly once, as the bearer of `GET /user`, to the one address the forge names; GitHub's `X-OAuth-Scopes`
 * answer must survive the adapter and decide what is refused; and a refusal must leave nothing filed.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { FetchPort } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { GITHUB_TOKEN_SCOPES } from '../../../contract/index.ts';
import { FetchGithubHttp } from '../../../daemon/adapters/github-http.ts';
import type { AccountBook } from '../../../daemon/lib/accounts.ts';
import { TokenConnect } from '../../../daemon/lib/token-connect.ts';
import { breathe } from '../../support/breathe.ts';

const TOKEN = `ghp_${'w5Rt'.repeat(9)}`;

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly body: string;
}

let server: ReturnType<typeof Bun.serve>;
let seen: Seen[] = [];
let reached: string[] = [];
let scopes: string | null = GITHUB_TOKEN_SCOPES.join(', ');
let status = 200;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      seen.push({
        method: request.method,
        path: url.pathname,
        authorization: request.headers.get('authorization'),
        body: await request.text(),
      });
      return new Response(
        JSON.stringify(status === 200 ? { id: 4242, login: 'octo-loop' } : { message: 'Bad credentials' }),
        {
          status,
          headers: { 'content-type': 'application/json', ...(scopes === null ? {} : { 'x-oauth-scopes': scopes }) },
        },
      );
    },
  });
});
afterAll(() => server.stop(true));

const loopback: FetchPort = {
  request: async (url, init) => {
    const target = new URL(url);
    reached.push(target.host);
    return await fetch(`http://127.0.0.1:${server.port}${target.pathname}${target.search}`, init);
  },
};

/** A book that only remembers what was filed; the sealed store and its lock are covered by the unit tests. */
function book() {
  const filed: Array<{
    id: string;
    scopes: readonly string[];
    connectedBy?: string;
    token: string;
    keepExisting: boolean;
  }> = [];
  const fake = {
    find: async () => undefined,
    upsert: async (
      facts: { id: string; scopes: readonly string[]; connectedBy?: string },
      token: string,
      options?: { keepExisting?: boolean },
    ) => {
      filed.push({ ...facts, token, keepExisting: options?.keepExisting === true });
      return facts;
    },
  } as unknown as AccountBook;
  return { fake, filed };
}
const reset = () => {
  seen = [];
  reached = [];
  scopes = GITHUB_TOKEN_SCOPES.join(', ');
  status = 200;
};
const connector = (fake: AccountBook) =>
  new TokenConnect({ http: new FetchGithubHttp(loopback, breathe), book: fake, accepted: () => undefined });

describe('a token over a real socket', () => {
  test('crosses it once, as the bearer of GET /user at api.github.com, and the scopes header decides', async () => {
    reset();
    const { fake, filed } = book();
    const answer = await connector(fake).connect('github', TOKEN, false);
    expect(answer).toEqual({
      accountId: 'github-4242',
      login: 'octo-loop',
      scopes: [...GITHUB_TOKEN_SCOPES],
      replaced: false,
    });
    expect(seen).toEqual([{ method: 'GET', path: '/user', authorization: `Bearer ${TOKEN}`, body: '' }]);
    expect(reached).toEqual(['api.github.com']);
    expect(filed).toEqual([
      expect.objectContaining({ id: 'github-4242', token: TOKEN, connectedBy: 'token', keepExisting: true }),
    ]);
  });

  test('a missing scope in the real header is refused by name and files nothing', async () => {
    reset();
    scopes = 'repo, read:user, user:email';
    const { fake, filed } = book();
    const refusal = await connector(fake)
      .connect('github', TOKEN, false)
      .then(
        () => undefined,
        error => error as ApiError,
      );
    expect(refusal).toBeInstanceOf(ApiError);
    expect(refusal?.message).toContain('read:org');
    expect(refusal?.message).not.toContain(TOKEN);
    expect(filed).toEqual([]);
  });

  test('no scopes header at all (a fine-grained token) and a 401 are each refused, and neither files anything', async () => {
    const { fake, filed } = book();
    reset();
    scopes = null;
    const none = await connector(fake)
      .connect('github', TOKEN, false)
      .catch(error => error as ApiError);
    expect((none as ApiError).code).toBe('token_wrong_kind');
    reset();
    status = 401;
    const bad = await connector(fake)
      .connect('github', TOKEN, false)
      .catch(error => error as ApiError);
    expect((bad as ApiError).code).toBe('token_rejected');
    expect(filed).toEqual([]);
  });

  test('a fine-grained token never reaches the socket at all', async () => {
    reset();
    const { fake } = book();
    const refused = await connector(fake)
      .connect('github', `github_pat_${'B2'.repeat(30)}`, false)
      .catch(error => error as ApiError);
    expect((refused as ApiError).code).toBe('token_wrong_kind');
    expect(seen).toEqual([]);
  });
});
