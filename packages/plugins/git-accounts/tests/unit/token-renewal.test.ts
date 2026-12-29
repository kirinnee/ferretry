/**
 * A key that ends ("Expiring access tokens": 8 hours, renewed with a refresh key that counts ONCE): kept together with its renewal key in one sealed
 * entry, renewed shortly before the end, once after a 401, one renewal at a time for each account, written before anybody gets the new key, and
 * only a refused renewal key is the end of the sign-in. No raw key appears in any answer.
 */
import { describe, expect, test } from 'bun:test';
import type { SealedDocumentHandle } from '@ferretry/core-vault/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import type { GitAccount, GitAccountId, GitAccountsFile } from '../../contract/index.ts';
import { START_RULES } from '../../contract/index.ts';
import { AccountBook } from '../../daemon/lib/accounts.ts';
import { openCredential, sealCredential } from '../../daemon/lib/credential.ts';
import type { GithubRequest, GithubResponse } from '../../daemon/lib/github-http.ts';
import { GitAccountsService } from '../../daemon/lib/service.ts';
import { renewBefore, TokenRenewal } from '../../daemon/lib/token-renewal.ts';

const ID = 'github-4242' as GitAccountId;
const FACTS = {
  id: ID,
  provider: 'github' as const,
  host: 'github.com',
  hostUserId: '4242',
  login: 'octo',
  scopes: ['repo'],
  connectedBy: 'device' as const,
};
const SECOND = 1000;
const HOUR = 3_600_000;

const rig = (now = { ms: 1_000_000 }) => {
  let file: GitAccountsFile = { format: 1, accounts: [] };
  const state = {
    read: async () => ({ ok: true, value: file }),
    update: async (_def: unknown, change: (current: GitAccountsFile) => GitAccountsFile) => {
      file = change(file);
      return { ok: true };
    },
  } as unknown as StatePort;
  const sealed = new Map<string, string>();
  const writes: string[] = [];
  let failWrites = false;
  const tokens = {
    get: async (name: string) => sealed.get(name),
    put: async (name: string, value: string) => {
      if (failWrites) throw new Error('the vault could not write');
      sealed.set(name, value);
      writes.push(name);
    },
    delete: async (name: string) => sealed.delete(name),
  } as unknown as SealedDocumentHandle;
  const book = new AccountBook(state, tokens, () => '2026-12-21T00:00:00.000Z');
  /** What GitHub answers to the next requests; the requests are kept (what the key was and what was asked). */
  const requests: GithubRequest[] = [];
  const answers: (GithubResponse | Error | (() => Promise<GithubResponse>))[] = [];
  let userStatus = 200;
  const userStatusOf = new Map<string, number>();
  const http = {
    request: async (request: GithubRequest): Promise<GithubResponse> => {
      requests.push(request);
      if (request.url.endsWith('/user'))
        return { status: userStatusOf.get(request.bearer ?? '') ?? userStatus, body: {}, headers: {} };
      const next = answers.shift();
      if (next === undefined) throw new Error('no answer scripted');
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? await next() : next;
    },
  };
  const renewal = new TokenRenewal({ http: http as never, book, clientId: () => 'Ov23-test', nowMs: () => now.ms });
  const renewedAnswer = (access: string, refresh: string, expiresIn = 120): GithubResponse => ({
    status: 200,
    body: {
      access_token: access,
      refresh_token: refresh,
      expires_in: expiresIn,
      refresh_token_expires_in: 6 * 30 * 86_400,
    },
    headers: {},
  });
  const seed = (credential: Parameters<typeof book.upsert>[1]) => book.upsert(FACTS, credential);
  return {
    book,
    renewal,
    http,
    now,
    sealed,
    writes,
    requests,
    answers,
    renewedAnswer,
    seed,
    setUserStatus: (status: number, bearer?: string): void => {
      if (bearer === undefined) userStatus = status;
      else userStatusOf.set(bearer, status);
    },
    failWrites: (fail: boolean) => (failWrites = fail),
    tokensRequests: () => requests.filter(request => !request.url.endsWith('/user')),
    account: (): GitAccount | undefined => file.accounts[0],
  };
};
const ending = (now: number, inMs: number, life = 120 * SECOND) => ({
  access: 'ghu_old',
  refresh: 'ghr_old',
  accessEndsAt: now + inMs,
  lifeMs: life,
  refreshEndsAt: now + 100 * HOUR,
});

describe('the credential sealed under an account', () => {
  test('a bare key is read as a key with no end, and a key with no end is sealed bare, as every entry was before', () => {
    expect(openCredential('ghu_plain')).toEqual({ access: 'ghu_plain' });
    expect(sealCredential({ access: 'ghu_plain' })).toBe('ghu_plain');
  });

  test('a key known to have no end is sealed as the entry (never as a bare key) and comes back with its mark', () => {
    expect(sealCredential({ access: 'a', noEnd: true })).toBe('{"v":1,"access":"a","noEnd":true}');
    expect(openCredential(sealCredential({ access: 'a', noEnd: true }))).toEqual({ access: 'a', noEnd: true });
  });

  test('both halves and both ends come back whole from the one entry', () => {
    const whole = { access: 'a', refresh: 'r', accessEndsAt: 5, lifeMs: 4, refreshEndsAt: 9 };
    expect(openCredential(sealCredential(whole))).toEqual(whole);
  });

  test('an entry that looks like the JSON one but is not is refused, with no value in the words', () => {
    for (const bad of ['{', '{"v":2,"access":"SECRET"}', '{"v":1}', '{"v":1,"access":"SECRET","extra":1}'])
      expect(() => openCredential(bad)).toThrow(/not readable/u);
    expect(() => openCredential('{"v":1,"access":"SECRET","extra":1}')).not.toThrow(/SECRET/u);
  });
});

describe('when a key is renewed', () => {
  test('the time before the end is the smaller of ten minutes and a tenth of the key’s life', () => {
    expect(renewBefore(120 * SECOND)).toBe(12 * SECOND);
    expect(renewBefore(8 * HOUR)).toBe(10 * 60 * SECOND);
    expect(renewBefore(undefined)).toBe(10 * 60 * SECOND);
  });

  test('a key with time left is handed out as it is and GitHub is not asked', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 100 * SECOND));
    expect(await it.renewal.fresh(ID, 'github')).toBe('ghu_old');
    expect(it.requests).toHaveLength(0);
  });

  test('a key within the time of its end is renewed first: ONE request, and the new pair is written whole before the key is given out', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 10 * SECOND));
    const writesBefore = it.writes.length;
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    expect(await it.renewal.fresh(ID, 'github')).toBe('ghu_new');
    expect(it.tokensRequests()).toHaveLength(1);
    expect(it.tokensRequests()[0]?.form).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'ghr_old',
      client_id: 'Ov23-test',
    });
    expect(it.writes.length - writesBefore).toBe(1);
    expect(await it.book.credential(ID)).toMatchObject({ access: 'ghu_new', refresh: 'ghr_new', lifeMs: 120 * SECOND });
  });

  test('twenty callers at once share ONE renewal, and all get the same new key', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    let release = (): void => undefined;
    it.answers.push(async () => {
      await new Promise<void>(resolve => (release = resolve));
      return it.renewedAnswer('ghu_new', 'ghr_new');
    });
    const callers = Array.from({ length: 20 }, () => it.renewal.fresh(ID, 'github'));
    await new Promise(resolve => setTimeout(resolve, 5));
    release();
    expect(await Promise.all(callers)).toEqual(Array.from({ length: 20 }, () => 'ghu_new'));
    expect(it.tokensRequests()).toHaveLength(1);
  });

  test('a write that fails is the end of the sign-in: the old pair is not handed out as good again', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.failWrites(true);
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'refused' });
  });

  test('no answer, a 500 or an answer nobody knows is NOT a sign-out: nothing is written, the old key stays, and the next call tries again', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    const writesBefore = it.writes.length;
    it.answers.push(
      new Error('no answer'),
      { status: 503, body: {}, headers: {} },
      { status: 429, body: { error: 'rate_limited' }, headers: {} },
    );
    for (let i = 0; i < 3; i += 1) expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'unreachable' });
    expect(it.writes.length).toBe(writesBefore);
    expect((await it.book.credential(ID))?.refresh).toBe('ghr_old');
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'renewed', access: 'ghu_new' });
  });

  test('an ANSWER with another error (a client id changed, an app deleted) is "unknown", never "unreachable": the caller looks at the key itself', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push({ status: 200, body: { error: 'incorrect_client_credentials' }, headers: {} });
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'unknown' });
  });

  test('a 4xx with nothing readable (a 404 page for a client id GitHub does not know) is "unknown"; a 200 nobody can read is "unreachable"', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push(
      { status: 404, body: null, headers: {} },
      { status: 400, body: {}, headers: {} },
      { status: 200, body: null, headers: {} },
    );
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'unknown' });
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'unknown' });
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'unreachable' });
  });

  test('a refused refresh key is not asked with again until the pair changes', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push({ status: 200, body: { error: 'bad_refresh_token' }, headers: {} });
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'refused' });
    for (let i = 0; i < 3; i += 1) expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'refused' });
    expect(it.tokensRequests()).toHaveLength(1);
    await it.seed({
      access: 'ghu_again',
      refresh: 'ghr_again',
      accessEndsAt: it.now.ms + 5 * SECOND,
      lifeMs: 120 * SECOND,
    });
    it.answers.push(it.renewedAnswer('ghu_next', 'ghr_next'));
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'renewed', access: 'ghu_next' });
  });

  test('a caller that read the old pair just before another renewal ended is answered with the stored key, and the new pair is not renewed again', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    expect(await it.renewal.renew(ID, 'github', 'ghr_old')).toEqual({ kind: 'renewed', access: 'ghu_new' });
    expect(await it.renewal.renew(ID, 'github', 'ghr_old')).toEqual({ kind: 'renewed', access: 'ghu_new' });
    expect(it.tokensRequests()).toHaveLength(1);
  });

  test('only bad_refresh_token is the end', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push({ status: 200, body: { error: 'bad_refresh_token' }, headers: {} });
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'refused' });
    it.answers.push({ status: 200, body: { error: 'bad_refresh_token' }, headers: {} });
    expect(await it.renewal.fresh(ID, 'github')).toBe('ghu_old');
  });

  test('a key typed by hand, or a key with no end, has nothing to renew and is left as it is', async () => {
    const it = rig();
    await it.seed('ghp_classic');
    expect(await it.renewal.fresh(ID, 'github')).toBe('ghp_classic');
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'none' });
    await it.seed({ access: 'ghu_no_end', refresh: 'ghr_x' });
    expect(await it.renewal.fresh(ID, 'github')).toBe('ghu_no_end');
    expect(it.requests).toHaveLength(0);
  });

  test('a person who signed in again while GitHub was asked keeps the new pair; the answer of the old one is dropped', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push(async () => {
      await it.seed({
        access: 'ghu_signed_in_again',
        refresh: 'ghr_signed_in_again',
        accessEndsAt: it.now.ms + HOUR,
        lifeMs: HOUR,
      });
      return it.renewedAnswer('ghu_from_old_pair', 'ghr_from_old_pair');
    });
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'renewed', access: 'ghu_signed_in_again' });
    expect((await it.book.credential(ID))?.refresh).toBe('ghr_signed_in_again');
  });

  test('a key that GitHub gives with no renewal key is kept as it is (no end said)', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push({ status: 200, body: { access_token: 'ghu_no_end_now' }, headers: {} });
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'renewed', access: 'ghu_no_end_now' });
    expect(await it.book.credential(ID)).toEqual({ access: 'ghu_no_end_now' });
  });
});

describe('the service with a key that ends', () => {
  const service = (
    it: ReturnType<typeof rig> & { apiStatus: number },
    statusOfKey: Readonly<Record<string, number>> = {},
  ) => {
    const heard: boolean[] = [];
    const sent: (string | undefined)[] = [];
    const http = {
      request: async (request: GithubRequest): Promise<GithubResponse> => {
        if (request.url.includes('login/oauth')) return await it.http.request(request);
        sent.push(request.bearer);
        if (request.url.endsWith('/user')) return await it.http.request(request);
        const status = statusOfKey[request.bearer ?? ''] ?? it.apiStatus;
        request.onApiStatus?.(status);
        return { status, body: {}, headers: {} };
      },
    };
    const built = new GitAccountsService(
      it.book,
      http as never,
      {} as never,
      {} as never,
      () => undefined,
      async () => [],
      async () => ({}) as never,
      (_id, work) => work(),
      () => START_RULES,
      undefined,
      undefined,
      it.renewal,
    );
    built.watchSignIn((_id, refused) => heard.push(refused));
    return { built, heard, sent };
  };

  test('a call on a key that ends soon is made with the renewed key', async () => {
    const it = Object.assign(rig(), { apiStatus: 200 });
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    const { built, sent } = service(it);
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    expect(sent).toEqual(['ghu_new']);
  });

  test('a 401 and GitHub accepts the key as it is: nothing is renewed (a renewal ends the old key under every command that runs)', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(200);
    const { built, heard } = service(it);
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(heard).toEqual([false]);
    expect(it.tokensRequests()).toHaveLength(0);
  });

  test('a 401 and the key is refused twice: it is renewed ONCE and GitHub is asked with the new key: a good answer marks nothing', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(401, 'ghu_old');
    it.setUserStatus(200, 'ghu_new');
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    const { built, heard } = service(it, { ghu_new: 200 });
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(heard).not.toContain(true);
    expect(it.tokensRequests()).toHaveLength(1);
  });

  test('a refused renewal key is the end of the sign-in: marked and told once; the dead key is not asked with again', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(401);
    it.answers.push({ status: 200, body: { error: 'bad_refresh_token' }, headers: {} });
    const { built, heard } = service(it);
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(heard).toEqual([true]);
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(it.tokensRequests()).toHaveLength(1);
  });

  test('a renewal answered with an unknown error and a key that ended: the account IS marked (the notice comes)', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(401);
    it.answers.push({ status: 200, body: { error: 'incorrect_client_credentials' }, headers: {} });
    const { built, heard } = service(it);
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(heard).toEqual([true]);
  });

  test('a marked account whose renewal then works loses its mark in the same look', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(401, 'ghu_old');
    it.setUserStatus(200, 'ghu_new');
    it.answers.push({ status: 200, body: { error: 'incorrect_client_credentials' }, headers: {} });
    const { built, heard } = service(it);
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(heard).toEqual([true]);
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    // An account that is marked already is looked at by the clock (the look after 1, 5, 30 minutes), not by a new 401.
    built.lookAgain(ID);
    await built.settled();
    expect(heard).toEqual([true, false]);
  });

  test('a 401 with no answer from the renewal says nothing, and a later 401 tries the same pair again', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(401, 'ghu_old');
    it.setUserStatus(200, 'ghu_new');
    it.answers.push(new Error('no answer'));
    const { built, heard } = service(it, { ghu_new: 200 });
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(heard).toEqual([]);
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(heard).not.toContain(true);
    expect(it.tokensRequests()).toHaveLength(2);
  });

  test('a renewal is no new sign-in: signInEpoch moves for a sign-in and a removal, never for a renewal', async () => {
    const it = Object.assign(rig(), { apiStatus: 200 });
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    const { built } = service(it);
    const before = built.signInEpoch(ID);
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    expect(built.signInEpoch(ID)).toBe(before);
    built.accepted(ID);
    expect(built.signInEpoch(ID)).toBe(before + 1);
  });

  test('the key is made fresh BEFORE the call counts: the first answer after a long sleep is the answer, with the renewed key', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    const { built, heard, sent } = service(it, { ghu_new: 200 });
    const answer = await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(answer.status).toBe(200);
    expect(sent).toEqual(['ghu_new']);
    expect(heard).not.toContain(true);
  });

  test('a key GitHub ended before its time: the 401 waits for the renewal and the call is asked once more with the new key, with no mark', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(401, 'ghu_old');
    it.setUserStatus(200, 'ghu_new');
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    const { built, heard, sent } = service(it, { ghu_new: 200 });
    const answer = await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(answer.status).toBe(200);
    // the call with the old key, the looks at both keys, and the call asked once more with the new one
    expect([sent[0], sent.at(-1)]).toEqual(['ghu_old', 'ghu_new']);
    expect(it.tokensRequests()).toHaveLength(1);
    expect(heard).not.toContain(true);
  });

  test('a 401 that is no word about the key (/user accepts it) renews nothing; a path that always says 401, called three times, renews nothing', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(200);
    const { built, heard, sent } = service(it);
    for (let i = 0; i < 3; i += 1) {
      const answer = await built.api(ID, { method: 'GET', path: '/user/repos' });
      expect(answer.status).toBe(401);
    }
    await built.settled();
    expect(it.tokensRequests()).toHaveLength(0);
    expect(new Set(sent)).toEqual(new Set(['ghu_old']));
    expect(heard).not.toContain(true);
  });

  test('a key that is refused and cannot be renewed answers the 401 as before', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(401);
    it.answers.push({ status: 200, body: { error: 'bad_refresh_token' }, headers: {} });
    const { built, heard } = service(it);
    const answer = await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(answer.status).toBe(401);
    expect(heard).toEqual([true]);
  });

  test('a vault that cannot be read after the 401 answers the 401 as before, and marks nothing', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(200);
    let armed = false;
    const asked = it.http.request;
    it.http.request = async request => {
      // The second look has asked GitHub: from here the vault cannot be read.
      if (request.url.endsWith('/user')) armed = true;
      return await asked(request);
    };
    const read = it.book.credential.bind(it.book);
    Object.assign(it.book, {
      credential: async (id: GitAccountId) => {
        if (armed) throw new Error('the vault could not be read');
        return await read(id);
      },
    });
    const { built, heard } = service(it);
    const answer = await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(armed).toBe(true);
    expect(answer.status).toBe(401);
    expect(heard).not.toContain(true);
  });

  test('isMarked says whether GitHub is still thought to refuse the account: yes once marked, no once signed in again', async () => {
    const it = Object.assign(rig(), { apiStatus: 401 });
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.setUserStatus(401);
    it.answers.push({ status: 200, body: { error: 'bad_refresh_token' }, headers: {} });
    const { built } = service(it);
    expect(built.isMarked(ID)).toBe(false);
    await built.api(ID, { method: 'GET', path: '/user/repos' });
    await built.settled();
    expect(built.isMarked(ID)).toBe(true);
    built.accepted(ID);
    expect(built.isMarked(ID)).toBe(false);
  });
});

describe('a stop with a renewal on its way', () => {
  const clock = () => {
    const timers: (() => void)[] = [];
    return { timers, after: (_ms: number, fn: () => void) => (timers.push(fn), () => undefined) };
  };

  test('with nothing on its way it returns at once, and sets no timer', async () => {
    const it = rig();
    const c = clock();
    await it.renewal.quiet(5000, c.after);
    expect(c.timers).toHaveLength(0);
  });

  test('it waits until the renewal has written the new pair', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    let release: (answer: GithubResponse) => void = () => undefined;
    let asked = false;
    it.answers.push(
      () =>
        new Promise<GithubResponse>(resolve => {
          asked = true;
          release = resolve;
        }),
    );
    const renewing = it.renewal.renew(ID, 'github');
    while (!asked) await Bun.sleep(1);
    const c = clock();
    let stopped = false;
    const stop = it.renewal.quiet(5000, c.after).then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false);
    release(it.renewedAnswer('ghu_new', 'ghr_new'));
    await renewing;
    await stop;
    expect((await it.book.credential(ID))?.refresh).toBe('ghr_new');
  });

  test('a renewal that takes longer than the wait is left to its own end', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 5 * SECOND));
    it.answers.push(() => new Promise<GithubResponse>(() => undefined));
    void it.renewal.renew(ID, 'github');
    await Promise.resolve();
    const c = clock();
    const stop = it.renewal.quiet(5000, c.after);
    await Promise.resolve();
    c.timers[0]?.();
    await stop;
  });
});

describe('a gh command that ran while its key was renewed', () => {
  test('hears so, keeps its exit code, and marks nothing', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 100 * SECOND));
    it.answers.push(it.renewedAnswer('ghu_new', 'ghr_new'));
    const heard: boolean[] = [];
    const spawn = {
      runBytes: async () => {
        // GitHub ends the old key under the running command: the renewal that does it is this account's own.
        await it.renewal.renew(ID, 'github');
        return {
          exitCode: 1,
          stdout: new Uint8Array(),
          stderr: 'HTTP 401: Bad credentials (https://api.github.com/graphql)',
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
    };
    const scratch = {
      open: async () => ({
        path: '/tmp/gh-scratch/one',
        makeDirectory: async () => undefined,
        writeFile: async () => undefined,
        close: async () => undefined,
      }),
    };
    const built = new GitAccountsService(
      it.book,
      { request: async () => ({ status: 200, body: {}, headers: {} }) } as never,
      spawn as never,
      scratch as never,
      () => undefined,
      async () => [],
      async () =>
        ({ program: '/usr/bin/gh', path: '/usr/bin', verify: async () => true, formatter: async () => ({}) }) as never,
      (_id, work) => work(),
      () => START_RULES,
      undefined,
      undefined,
      it.renewal,
    );
    built.watchSignIn((_id, refused) => heard.push(refused));
    const result = await built.run(ID, { program: 'gh', args: ['pr', 'list'], forFerret: false });
    await built.settled();
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('renewed while this command ran');
    expect(result.stderr).not.toContain('Bad credentials');
    expect(heard).not.toContain(true);
    expect(built.isMarked(ID)).toBe(false);
  });
});

describe('what an account row may say about its key’s end', () => {
  test('a renewal key that is held and not refused or ended: renews', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 100 * SECOND));
    expect(await it.renewal.keyEnds(ID)).toBe('renews');
  });

  test('a renewal key whose own end has come says nothing', async () => {
    const it = rig();
    await it.seed({ ...ending(it.now.ms, 100 * SECOND), refreshEndsAt: it.now.ms - 1 });
    expect(await it.renewal.keyEnds(ID)).toBeUndefined();
  });

  test('a renewal key GitHub refused says nothing', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 1 * SECOND));
    it.answers.push({ status: 200, body: { error: 'bad_refresh_token' }, headers: {} });
    expect(await it.renewal.renew(ID, 'github')).toEqual({ kind: 'refused' });
    expect(await it.renewal.keyEnds(ID)).toBeUndefined();
  });

  test('a sign-in with no end and no renewal key: never; a bare key (typed by hand or stored before the mark) and an account with no entry say nothing', async () => {
    const it = rig();
    await it.seed({ access: 'ghu_endless', noEnd: true });
    expect(await it.renewal.keyEnds(ID)).toBe('never');
    await it.seed({ access: 'ghp_typed' });
    expect(await it.renewal.keyEnds(ID)).toBeUndefined();
    expect(await it.renewal.keyEnds('github-999' as GitAccountId)).toBeUndefined();
  });

  test('the account list carries it, live: renews and never; nothing without a renewal, nothing beside a refusal', async () => {
    const it = rig();
    await it.seed(ending(it.now.ms, 100 * SECOND));
    const make = (renewal: TokenRenewal | undefined) =>
      new GitAccountsService(
        it.book,
        { request: async () => ({ status: 200, body: {}, headers: {} }) } as never,
        {} as never,
        {} as never,
        () => undefined,
        async () => [],
        async () => ({}) as never,
        (_id, work) => work(),
        () => START_RULES,
        undefined,
        undefined,
        renewal,
      );
    expect((await make(it.renewal).list())[0]?.keyEnds).toBe('renews');
    expect((await make(undefined).list())[0]?.keyEnds).toBeUndefined();
    await it.seed({ access: 'ghu_endless', noEnd: true });
    expect((await make(it.renewal).list())[0]?.keyEnds).toBe('never');
    // GitHub refuses the key: the row says to sign in again, and says nothing about its end
    it.setUserStatus(401);
    const refused = make(it.renewal);
    await refused.api(ID, { method: 'GET', path: '/user' }).catch(() => undefined);
    const [row] = await refused.list();
    expect(row?.needsReconnect).toBe(true);
    expect(row?.keyEnds).toBeUndefined();
  });
});
