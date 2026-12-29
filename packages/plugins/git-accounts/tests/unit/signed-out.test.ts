/**
 * One "sign in again" notice per GitHub sign-out (site-warden limits, case 14): raised on a 401, once, kept across a
 * restart, closed when the account works again or goes, and nothing on any other answer.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { SealedDocumentHandle } from '@ferretry/core-vault/contract';
import type { FetchPort, StatePort } from '@ferretry/kernel/contract';
import type { GitAccount, GitAccountId, GitAccountsFile } from '../../contract/index.ts';
import { START_RULES } from '../../contract/index.ts';
import { FetchGithubHttp } from '../../daemon/adapters/github-http.ts';
import { SignedOutNotices } from '../../daemon/features/signed-out/notices.ts';
import { AccountBook } from '../../daemon/lib/accounts.ts';
import { GitAccountsService } from '../../daemon/lib/service.ts';
import { breathe } from '../support/breathe.ts';

const ID = 'github-4242' as GitAccountId;
const account = (rest: Partial<GitAccount> = {}): GitAccount => ({
  id: ID,
  provider: 'github',
  host: 'github.com',
  hostUserId: '4242',
  login: 'octo',
  scopes: ['repo'],
  keys: {},
  createdAt: '2026-12-21T00:00:00.000Z',
  ...rest,
});

/** The real account book over an in-memory state file. */
function memoryBook(initial: readonly GitAccount[] = [account()]) {
  let file: GitAccountsFile = { format: 1, accounts: [...initial] };
  const state = {
    read: async () => ({ ok: true, value: file }),
    update: async (_def: unknown, change: (current: GitAccountsFile) => GitAccountsFile) => {
      file = change(file);
      return { ok: true };
    },
  } as unknown as StatePort;
  const tokens = {
    get: async () => 'gho_FAKE_TOKEN_0123456789abcdefABCDEF',
    delete: async () => undefined,
  } as unknown as SealedDocumentHandle;
  const book = new AccountBook(state, tokens, () => '2026-12-21T00:00:00.000Z');
  return Object.assign(book, { accounts: () => file.accounts });
}

function world(
  options: {
    asks?: 'absent';
    broken?: { value: boolean };
    failing?: { raise: number; close: number };
    login?: string;
  } = {},
) {
  const store = new StubAsksV2Store();
  const real = store.view('git-accounts');
  const failing = options.failing ?? { raise: 0, close: 0 };
  /** The real view, except that `raise` / `close` reject while their counter is above zero. */
  const view = new Proxy(real, {
    get(target, name) {
      const value = Reflect.get(target, name, target) as unknown;
      if ((name === 'raise' || name === 'close') && typeof value === 'function')
        return async (...args: unknown[]) => {
          if (failing[name] > 0) {
            failing[name] -= 1;
            throw new Error(`Asks ${name} failed`);
          }
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  const book = memoryBook(options.login === undefined ? undefined : [account({ login: options.login })]);
  const warnings: string[] = [];
  let minute = 0;
  const lookups = { count: 0 };
  const notices = () =>
    new SignedOutNotices({
      asks: () => {
        lookups.count += 1;
        if (options.broken?.value === true) throw new Error('Asks is down');
        return options.asks === 'absent' ? undefined : view;
      },
      book,
      now: () => `2026-12-21T10:${String(minute++).padStart(2, '0')}:00.000Z`,
      warn: message => warnings.push(message),
    });
  const all = async () => (await view.find({ state: ['open', 'answered', 'dismissed', 'archived'] })).rows;
  const open = async () => (await view.find({ state: ['open'] })).rows;
  return { view, book, warnings, notices, all, open, lookups };
}

describe('a GitHub account GitHub no longer accepts', () => {
  test('raises ONE notice that names the account, however often it is refused', async () => {
    const it = world();
    const notices = it.notices();
    await notices.changed(ID, true);
    await notices.changed(ID, true);
    await notices.reconcile();
    expect((await it.all()).map(row => row.title)).toEqual(['GitHub @octo needs signing in']);
  });

  test('closes it once the account works again, and a later sign-out raises a new one', async () => {
    const it = world();
    const notices = it.notices();
    await notices.changed(ID, true);
    await notices.changed(ID, false);
    expect(await it.open()).toEqual([]);
    expect(it.book.accounts()[0]).not.toHaveProperty('signedOut');

    await notices.changed(ID, true);
    expect(await it.open()).toHaveLength(1);
    expect(await it.all()).toHaveLength(2);
  });

  test('never says it again after a restart, even when the owner dismissed it', async () => {
    const it = world();
    await it.notices().changed(ID, true);
    const [row] = await it.open();
    await it.view.close(row!.id, { reason: 'dismissed' }, { requestId: 'owner' });

    await it.notices().reconcile();
    await it.notices().changed(ID, true);

    expect(await it.open()).toEqual([]);
    expect(await it.all()).toHaveLength(1);
  });

  test('closes it when the account is removed', async () => {
    const it = world();
    const notices = it.notices();
    await notices.changed(ID, true);
    await it.book.forget(ID);
    await notices.reconcile();
    expect(await it.open()).toEqual([]);
  });

  test('records the sign-out with no Asks, and raises nothing', async () => {
    const it = world({ asks: 'absent' });
    await it.notices().changed(ID, true);
    expect(it.book.accounts()[0]?.signedOut?.told).toBe(false);
    expect(await it.all()).toEqual([]);
  });

  test('says a failed write and raises at the next pass', async () => {
    const broken = { value: true };
    const it = world({ broken });
    const notices = it.notices();
    await notices.changed(ID, true);
    expect(it.warnings).toEqual(['git-accounts: the sign-in notice was not written']);
    broken.value = false;
    await notices.reconcile();
    expect(await it.open()).toHaveLength(1);
  });
});

describe('a notice that did not get written', () => {
  test('is retried by the next 401 from GitHub, with no change of state between the two', async () => {
    const broken = { value: true };
    const it = world({ broken });
    const notices = it.notices();
    await notices.changed(ID, true);
    expect(await it.open()).toEqual([]);
    broken.value = false;
    await notices.changed(ID, true);
    expect(await it.open()).toHaveLength(1);
  });

  test('a failed close is retried by the next good answer', async () => {
    const broken = { value: false };
    const it = world({ broken });
    const notices = it.notices();
    await notices.changed(ID, true);
    broken.value = true;
    await notices.changed(ID, false);
    expect(await it.open()).toHaveLength(1);
    broken.value = false;
    await notices.changed(ID, false);
    expect(await it.open()).toEqual([]);
  });

  test('a close that Asks itself rejected stays pending: the next good answer closes it', async () => {
    const failing = { raise: 0, close: 0 };
    const it = world({ failing });
    const notices = it.notices();
    await notices.changed(ID, true);
    failing.close = 1;
    await notices.changed(ID, false);
    expect(await it.open()).toHaveLength(1);
    await notices.changed(ID, false);
    expect(await it.open()).toEqual([]);
  });

  test('a raise that Asks rejected after a good answer is not forgotten when GitHub accepts the account again', async () => {
    const failing = { raise: 0, close: 0 };
    const it = world({ failing });
    const notices = it.notices();
    await notices.changed(ID, false);
    failing.raise = 1;
    await notices.changed(ID, true);
    expect(it.book.accounts()[0]?.signedOut).toBeDefined();
    await notices.changed(ID, false);
    expect(it.book.accounts()[0]).not.toHaveProperty('signedOut');
    expect(await it.open()).toEqual([]);
  });

  test('once settled, the same answer again looks nothing up', async () => {
    const it = world();
    const notices = it.notices();
    await notices.changed(ID, true);
    const settled = it.lookups.count;
    for (let i = 0; i < 5; i += 1) await notices.changed(ID, true);
    expect(it.lookups.count).toBe(settled);
    await notices.changed(ID, false);
    const recovered = it.lookups.count;
    for (let i = 0; i < 5; i += 1) await notices.changed(ID, false);
    expect(it.lookups.count).toBe(recovered);
  });

  test('answers told while one is being written run in order, and the same one twice is looked up once', async () => {
    const it = world();
    const notices = it.notices();
    await Promise.all([notices.changed(ID, true), notices.changed(ID, true)]);
    expect(it.lookups.count).toBe(1);
    await Promise.all([notices.changed(ID, false), notices.changed(ID, true)]);
    expect(await it.open()).toHaveLength(1);
    expect(it.book.accounts()[0]?.signedOut).toBeDefined();
  });

  test('a start pass settles what it found, so a refusal already told looks nothing up', async () => {
    const it = world();
    await it.notices().changed(ID, true);
    const fresh = it.notices();
    await fresh.reconcile();
    const before = it.lookups.count;
    await fresh.changed(ID, true);
    expect(it.lookups.count).toBe(before);
  });

  test('with no Asks it settles nothing, so the next answer tries again', async () => {
    const it = world({ asks: 'absent' });
    const notices = it.notices();
    await notices.changed(ID, true);
    const before = it.lookups.count;
    await notices.changed(ID, true);
    expect(it.lookups.count).toBeGreaterThan(before);
  });
});

describe('what counts as signed out', () => {
  const rig = (initial: readonly GitAccount[] = [account()]) => {
    const book = memoryBook(initial);
    const heard: boolean[] = [];
    let status = 200;
    let logStatus = 200;
    let logApi: number | undefined;
    let hold: Promise<void> | undefined;
    let logHold: Promise<void> | undefined;
    let logThrows: Error | undefined;
    /** Answers for the next requests, in order ('down' = no answer at all); then `status`. */
    const queued: (number | 'down')[] = [];
    /** The second look (a request with no `onApiStatus`) waits here while it is set. */
    let lookHold: Promise<void> | undefined;
    let looks = 0;
    const http = {
      // What the real adapter does: report the status the moment the headers arrive. `hold` delays that arrival (the
      // body-side ordering is judged against the real adapter below).
      request: async (request: { onApiStatus?: (status: number) => void }) => {
        const look = request.onApiStatus === undefined;
        if (look) looks += 1;
        const next = queued.shift();
        const answer = next ?? status;
        await (look ? lookHold : hold);
        if (answer === 'down') throw new Error('no answer');
        request.onApiStatus?.(answer);
        return { status: answer, body: {}, headers: {} };
      },
      // What the real reader does: report the API host's own answer the moment it arrives, THEN read the blob host.
      logText: async (request: { onApiStatus: (status: number) => void }) => {
        request.onApiStatus(logApi ?? logStatus);
        await logHold;
        if (logThrows !== undefined) throw logThrows;
        return { status: logStatus };
      },
    };
    const service = new GitAccountsService(
      book,
      http as never,
      {} as never,
      {} as never,
      () => undefined,
      async () => [],
      async () => ({}) as never,
      (_id, work) => work(),
      () => START_RULES,
    );
    service.watchSignIn((_id, refused) => heard.push(refused));
    const call = async (answer: number) => {
      status = answer;
      await service.api(ID, { method: 'GET', path: '/user' });
      await service.settled();
    };
    const queue = (...answers: (number | 'down')[]) => queued.push(...answers);
    const holdLook = () => {
      let release = () => {};
      lookHold = new Promise<void>(resolve => (release = resolve));
      return () => {
        lookHold = undefined;
        release();
      };
    };
    const holdNext = () => {
      let release = () => {};
      hold = new Promise<void>(resolve => (release = resolve));
      return () => {
        hold = undefined;
        release();
      };
    };
    const setStatus = (answer: number) => (status = answer);
    const setLogStatus = (answer: number, api?: number) => {
      logStatus = answer;
      logApi = api;
    };
    const holdLogBlob = () => {
      let release = () => {};
      logHold = new Promise<void>(resolve => (release = resolve));
      return () => {
        logHold = undefined;
        release();
      };
    };
    const failLogBlob = (error: Error | undefined) => (logThrows = error);
    return {
      service,
      heard,
      call,
      holdNext,
      setStatus,
      setLogStatus,
      holdLogBlob,
      failLogBlob,
      queue,
      holdLook,
      looks: () => looks,
    };
  };
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));

  test('only a 401: not a 403, a rate limit, a missing page or an outage; a good answer takes it back once', async () => {
    const it = rig();
    for (const status of [403, 404, 429, 500, 503]) await it.call(status);
    expect(it.heard).toEqual([]);
    await it.call(200);
    await it.call(401);
    await it.call(401);
    await it.call(403);
    await it.call(200);
    await it.call(304);
    expect(it.heard).toEqual([false, true, true, false, false]);
  });

  test('a 401 and then a good answer: nobody is told the account is signed out', async () => {
    const it = rig();
    it.queue(401, 200);
    await it.call(401);
    expect(it.heard).not.toContain(true);
    expect((await it.service.list())[0]).not.toHaveProperty('needsReconnect');
  });

  test('a 401 and then a 401: the account is marked and told ONCE', async () => {
    const it = rig();
    it.queue(401, 401);
    await it.call(401);
    expect(it.heard).toEqual([true]);
    expect((await it.service.list())[0]?.needsReconnect).toBe(true);
  });

  test('a 401 and then a 500 or no answer: nothing is told, and the next 401 looks again', async () => {
    const it = rig();
    for (const second of [500, 'down'] as const) {
      it.queue(401, second);
      await it.call(401);
      expect(it.heard).toEqual([]);
      expect((await it.service.list())[0]).not.toHaveProperty('needsReconnect');
    }
    expect(it.looks()).toBe(2);
    it.queue(401, 401);
    await it.call(401);
    expect(it.looks()).toBe(3);
    expect(it.heard).toEqual([true]);
  });

  test('a new sign-in while the second look is out: nothing of the old look counts', async () => {
    const it = rig();
    const release = it.holdLook();
    it.queue(401, 401);
    await it.service.api(ID, { method: 'GET', path: '/user' });
    await settle();
    it.service.accepted(ID);
    release();
    await it.service.settled();
    expect(it.heard).toEqual([false]);
    expect((await it.service.list())[0]).not.toHaveProperty('needsReconnect');
  });

  test('401s heard while one look is out share it: GitHub is asked ONCE', async () => {
    const it = rig();
    const release = it.holdLook();
    it.queue(401, 401, 401);
    await it.service.api(ID, { method: 'GET', path: '/user' });
    await it.service.api(ID, { method: 'GET', path: '/user' });
    release();
    await it.service.settled();
    expect(it.looks()).toBe(1);
    expect(it.heard).toEqual([true]);
  });

  test('an account already marked is told again at once, with no second look', async () => {
    const it = rig();
    it.queue(401, 401);
    await it.call(401);
    expect(it.looks()).toBe(1);
    await it.call(401);
    expect(it.looks()).toBe(1);
    expect(it.heard).toEqual([true, true]);
  });

  test('a recorded sign-out stands after a restart until GitHub accepts the account', async () => {
    const it = rig([account({ signedOut: { at: '2026-12-21T09:00:00.000Z', told: true } })]);
    expect((await it.service.list())[0]?.needsReconnect).toBe(true);
    it.setStatus(401);
    await it.service.restore();
    await it.service.settled();
    expect(it.heard).toEqual([true]);
    expect((await it.service.list())[0]?.needsReconnect).toBe(true);
    await it.call(200);
    expect(it.heard).toEqual([true, false]);
  });

  test('at the start ONE look is made for each recorded sign-out, and a wrong mark clears by itself when GitHub accepts the account', async () => {
    const it = rig([account({ signedOut: { at: '2026-12-21T09:00:00.000Z', told: true } })]);
    it.setStatus(200);
    await it.service.restore();
    await it.service.settled();
    expect(it.looks()).toBe(1);
    // GitHub accepted the account at the start: it is told so (the notice layer then closes the record).
    expect(it.heard).toEqual([false]);
  });

  test('a 401 for the OLD token that lands after a new token was stored does not sign the new one out', async () => {
    const it = rig();
    it.setStatus(401);
    const release = it.holdNext();
    const late = it.service.api(ID, { method: 'GET', path: '/user' });
    await settle();
    it.service.accepted(ID);
    release();
    await late;
    expect(it.heard).toEqual([false]);
    expect((await it.service.list())[0]).not.toHaveProperty('needsReconnect');
    await it.call(401);
    expect(it.heard).toEqual([false, true]);
  });

  test('the same holds for a late merge, a late queue join, and an account removed meanwhile', async () => {
    const merge = { owner: 'o', name: 'r', number: 1, sha: 'abcdef0', method: 'squash' as const };
    const join = { pullRequestId: 'PR_kwDOabc', sha: 'abcdef0' };
    const cases: readonly [
      string,
      (it: ReturnType<typeof rig>) => Promise<unknown>,
      (it: ReturnType<typeof rig>) => unknown,
    ][] = [
      ['merge', it => it.service.mergePull(ID, merge), it => it.service.accepted(ID)],
      ['queue join', it => it.service.enqueuePull(ID, join), it => it.service.accepted(ID)],
      ['removal', it => it.service.api(ID, { method: 'GET', path: '/user' }), it => it.service.remove(ID)],
    ];
    for (const [, late, change] of cases) {
      const it = rig();
      it.setStatus(401);
      const release = it.holdNext();
      const pending = late(it);
      await settle();
      await change(it);
      release();
      await pending;
      expect(it.heard).not.toContain(true);
    }
  });

  test('a 401 on a merge or a queue join is a refusal, and a good one takes it back', async () => {
    const it = rig();
    const merge = { owner: 'o', name: 'r', number: 1, sha: 'abcdef0', method: 'squash' as const };
    const join = { pullRequestId: 'PR_kwDOabc', sha: 'abcdef0' };
    it.setStatus(401);
    await it.service.mergePull(ID, merge);
    await it.service.settled();
    expect(it.heard).toEqual([true]);
    it.setStatus(200);
    await it.service.mergePull(ID, merge);
    expect(it.heard).toEqual([true, false]);
    it.setStatus(401);
    await it.service.enqueuePull(ID, join);
    await it.service.settled();
    expect(it.heard).toEqual([true, false, true]);
  });

  test('a job log: the 401 the API host answers is a sign-out; a 401 from the blob host after the redirect is not', async () => {
    const it = rig();
    it.setLogStatus(401, 302);
    await it.service.jobLog(ID, { owner: 'o', repo: 'r', jobId: 7 }).catch(() => undefined);
    it.setLogStatus(403, 302);
    await it.service.jobLog(ID, { owner: 'o', repo: 'r', jobId: 7 }).catch(() => undefined);
    expect(it.heard).toEqual([false, false]);
    expect((await it.service.list())[0]).not.toHaveProperty('needsReconnect');
    it.setLogStatus(401, 401);
    it.setStatus(401);
    await it.service.jobLog(ID, { owner: 'o', repo: 'r', jobId: 7 }).catch(() => undefined);
    await it.service.settled();
    expect(it.heard).toEqual([false, false, true]);
    expect((await it.service.list())[0]?.needsReconnect).toBe(true);
  });

  test('a job log: a blob download still running cannot erase a sign-out recorded meanwhile', async () => {
    const it = rig();
    const job = { owner: 'o', repo: 'r', jobId: 7 };
    it.setLogStatus(200, 302);
    const release = it.holdLogBlob();
    const older = it.service.jobLog(ID, job).catch(() => undefined);
    await settle();
    expect(it.heard).toEqual([false]);
    await it.call(401);
    expect(it.heard).toEqual([false, true]);
    expect((await it.service.list())[0]?.needsReconnect).toBe(true);
    release();
    await older;
    expect(it.heard).toEqual([false, true]);
    expect((await it.service.list())[0]?.needsReconnect).toBe(true);
  });

  test('a job log: GitHub accepted the account, then the blob host failed: the recovery still counts', async () => {
    const it = rig([account({ signedOut: { at: '2026-12-21T09:00:00.000Z', told: true } })]);
    await it.service.restore();
    it.setLogStatus(200, 302);
    it.failLogBlob(new Error('blob host timed out'));
    await it.service.settled();
    await it.service.jobLog(ID, { owner: 'o', repo: 'r', jobId: 7 }).catch(() => undefined);
    // Once at the start (the look found GitHub accepting it), once for the log's own good answer.
    expect(it.heard).toEqual([false, false]);
  });
});

describe('what the REAL adapter reports before it reads a body (adapter + service + notices)', () => {
  /** A response whose headers are out at once and whose body ends only when told: with a text, or with a failure. */
  const gated = (status: number) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: c => (controller = c) });
    return {
      response: new Response(body, { status, headers: { 'content-type': 'application/json' } }),
      finish: (text = '{}') => {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
      break: () => controller.error(new Error('connection reset while reading the body')),
    };
  };
  const rig = () => {
    const it = world();
    const answers: ReturnType<typeof gated>[] = [];
    const network: FetchPort = { request: async () => answers.shift()!.response };
    const service = new GitAccountsService(
      it.book,
      new FetchGithubHttp(network, breathe),
      {} as never,
      {} as never,
      () => undefined,
      async () => [],
      async () => ({}) as never,
      (_id, work) => work(),
      () => START_RULES,
    );
    const notices = it.notices();
    service.watchSignIn((id, refused) => void notices.changed(id, refused));
    const ask = () => service.api(ID, { method: 'GET', path: '/user' });
    const idle = () => new Promise(resolve => setTimeout(resolve, 25));
    return { ...it, service, answers, ask, idle };
  };

  test('a 401 whose body then breaks still signs the account out and raises the notice', async () => {
    const it = rig();
    const bad = gated(401);
    const again = gated(401);
    again.finish();
    it.answers.push(bad, again);
    const pending = it.ask().then(
      () => 'answered',
      () => 'failed',
    );
    await it.idle();
    bad.break();
    expect(await pending).toBe('failed');
    await it.service.settled();
    await it.idle();
    expect(await it.open()).toHaveLength(1);
    expect((await it.service.list())[0]?.needsReconnect).toBe(true);
    expect(it.book.accounts()[0]?.signedOut).toBeDefined();
  });

  test('an older 200 whose body ends after a later 401 cannot close the newer notice', async () => {
    const it = rig();
    const older = gated(200);
    const newer = gated(401);
    const again = gated(401);
    again.finish();
    it.answers.push(older, newer, again);
    const first = it.ask();
    await it.idle();
    const second = it.ask();
    await it.idle();
    newer.finish();
    await second;
    await it.service.settled();
    await it.idle();
    expect(await it.open()).toHaveLength(1);
    older.finish();
    await first;
    await it.idle();
    expect(await it.open()).toHaveLength(1);
    expect((await it.service.list())[0]?.needsReconnect).toBe(true);
    expect(it.book.accounts()[0]?.signedOut).toBeDefined();
  });
});

describe('the words of a sign-out notice, for the longest account name', () => {
  test('keeps the title short and the whole account name in the details', async () => {
    const login = 'an-extremely-long-github-account-name-of-39';
    const it = world({ login });
    await it.notices().changed(ID, true);
    const [row] = await it.all();
    const full = await it.view.show(row?.id as never);
    expect(full?.title.length).toBeLessThanOrEqual(50);
    expect(full?.context).toContain(`@${login}`);
  });
});
