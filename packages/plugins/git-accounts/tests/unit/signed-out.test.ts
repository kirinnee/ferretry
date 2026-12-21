/**
 * One "sign in again" notice per GitHub sign-out (site-warden limits, case 14): raised on a 401, once, kept across a
 * restart, closed when the account works again or goes, and nothing on any other answer.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { SealedDocumentHandle } from '@ferretry/core-vault/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import type { GitAccount, GitAccountId, GitAccountsFile } from '../../contract/index.ts';
import { SignedOutNotices } from '../../daemon/features/signed-out/notices.ts';
import { AccountBook } from '../../daemon/lib/accounts.ts';
import { GitAccountsService } from '../../daemon/lib/service.ts';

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

function world(options: { asks?: 'absent'; broken?: { value: boolean } } = {}) {
  const store = new StubAsksV2Store();
  const view = store.view('git-accounts');
  const book = memoryBook();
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
    expect((await it.all()).map(row => row.title)).toEqual(['GitHub account @octo needs signing in again']);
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
    let hold: Promise<void> | undefined;
    const http = {
      request: async () => {
        const answer = status;
        await hold;
        return { status: answer, body: {}, headers: {} };
      },
      logText: async () => ({ status: logStatus }),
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
    );
    service.watchSignIn((_id, refused) => heard.push(refused));
    const call = async (answer: number) => {
      status = answer;
      await service.api(ID, { method: 'GET', path: '/user' });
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
    const setLogStatus = (answer: number) => (logStatus = answer);
    return { service, heard, call, holdNext, setStatus, setLogStatus };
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

  test('a recorded sign-out stands after a restart until GitHub accepts the account', async () => {
    const it = rig([account({ signedOut: { at: '2026-12-21T09:00:00.000Z', told: true } })]);
    expect((await it.service.list())[0]?.needsReconnect).toBe(true);
    await it.service.restore();
    await it.call(401);
    expect(it.heard).toEqual([true]);
    await it.call(200);
    expect(it.heard).toEqual([true, false]);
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
    expect(it.heard).toEqual([true]);
    it.setStatus(200);
    await it.service.mergePull(ID, merge);
    expect(it.heard).toEqual([true, false]);
    it.setStatus(401);
    await it.service.enqueuePull(ID, join);
    expect(it.heard).toEqual([true, false, true]);
  });

  test('a job log says nothing about the sign-in, whatever the log host answers', async () => {
    const it = rig();
    for (const answer of [401, 200, 403]) {
      it.setLogStatus(answer);
      await it.service.jobLog(ID, { owner: 'o', repo: 'r', jobId: 7 }).catch(() => undefined);
    }
    expect(it.heard).toEqual([]);
    expect((await it.service.list())[0]).not.toHaveProperty('needsReconnect');
  });
});
