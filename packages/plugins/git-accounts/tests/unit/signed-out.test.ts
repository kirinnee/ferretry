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
  const notices = () =>
    new SignedOutNotices({
      asks: () => {
        if (options.broken?.value === true) throw new Error('Asks is down');
        return options.asks === 'absent' ? undefined : view;
      },
      book,
      now: () => `2026-12-21T10:${String(minute++).padStart(2, '0')}:00.000Z`,
      warn: message => warnings.push(message),
    });
  const all = async () => (await view.find({ state: ['open', 'answered', 'dismissed', 'archived'] })).rows;
  const open = async () => (await view.find({ state: ['open'] })).rows;
  return { view, book, warnings, notices, all, open };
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

describe('what counts as signed out', () => {
  const rig = (initial: readonly GitAccount[] = [account()]) => {
    const book = memoryBook(initial);
    const heard: boolean[] = [];
    let status = 200;
    const http = { request: async () => ({ status, body: {}, headers: {} }) };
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
    return { service, heard, call };
  };

  test('only a 401: not a 403, a rate limit, a missing page or an outage; a good answer takes it back once', async () => {
    const it = rig();
    for (const status of [403, 404, 429, 500, 503, 200]) await it.call(status);
    expect(it.heard).toEqual([]);
    await it.call(401);
    await it.call(401);
    await it.call(403);
    await it.call(200);
    await it.call(304);
    expect(it.heard).toEqual([true, false]);
  });

  test('a recorded sign-out stands after a restart until GitHub accepts the account', async () => {
    const it = rig([account({ signedOut: { at: '2026-12-21T09:00:00.000Z', told: true } })]);
    expect((await it.service.list())[0]?.needsReconnect).toBe(true);
    await it.service.restore();
    await it.call(401);
    expect(it.heard).toEqual([]);
    await it.call(200);
    expect(it.heard).toEqual([false]);
  });
});
