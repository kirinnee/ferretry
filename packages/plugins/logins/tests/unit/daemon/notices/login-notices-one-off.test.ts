/**
 * The "<login> needs signing in again" request is said ONCE: its notice. An older build also made a small topic and agenda beside it (its
 * twin, found by `oneOffKey(endedEntry)`): a pass closes the twin while the notice is open, and both when that sign-in is no longer the
 * login's ended one, whatever became of the notice.
 */
import { describe, expect, it } from 'bun:test';
import { type AsksApiV2, oneOffKey } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withOneOff } from '@ferretry/core-asks/contract/v2/testing';
import type { Instant } from '@ferretry/std';
import type { NoticesState } from '../../../../contract/index.ts';
import { ENDED_BLOCKING_URGENCY } from '../../../../contract/ended-urgency.ts';
import { type LoginNoticeRow, LoginNotices, endedEntry } from '../../../../daemon/lib/notices/index.ts';
import type { LoginNotices as NoticesService } from '../../../../daemon/lib/notices/service.ts';

/** The raiser these tests run through the checker (`StubAsksV2` checks every daemon raise). */
export type Raiser = NoticesService;

const T0 = Date.parse('2026-12-08T17:14:00.000Z');
const iso = (ms: number): Instant => new Date(ms).toISOString() as Instant;
const EMPTY: NoticesState = { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} };
const dead = (signIn = 3, id = 'claude-4'): LoginNoticeRow => ({
  id,
  signInCounter: signIn,
  ended: { signIn, reason: 'time_limit', since: iso(T0) },
});
const alive = (id = 'claude-4'): LoginNoticeRow => ({ id, signInCounter: 9 });

function world() {
  const store = new StubAsksV2Store();
  const asks = withOneOff(store.view('logins'));
  let rows: readonly LoginNoticeRow[] = [];
  /** What every read after the first says (the login moved on while a pass ran); `'down'` is a read that fails. */
  let later: readonly LoginNoticeRow[] | 'down' | undefined;
  let reads = 0;
  let kept: NoticesState = EMPTY;
  const warnings: string[] = [];
  const make = () =>
    new LoginNotices({
      asks: () => asks,
      reader: {
        rows: async () => {
          reads += 1;
          if (reads > 1 && later === 'down') throw new Error('the logins are unreadable');
          return reads > 1 && later !== undefined && later !== 'down' ? later : rows;
        },
      },
      memory: {
        read: async () => kept,
        write: async next => {
          kept = next;
        },
      },
      subscriptionReminders: false,
      nowMs: () => T0,
      warn: message => warnings.push(message),
    });
  const notices = make();
  return {
    asks,
    notices,
    /** The service of the next process, over the same asks and the same memory. */
    restarted: make,
    /** What an older build made beside the request of this sign-in. */
    twin: async (key: string) => await asks.oneOff?.({ key, title: 'The same again', premise: 'p', after: 'a' }),
    warnings,
    set: (next: readonly LoginNoticeRow[]) => (rows = next),
    afterFirstRead: (next: readonly LoginNoticeRow[] | 'down') => {
      later = next;
      reads = 0;
    },
    open: async (key: string) => (await asks.find({ key, state: ['open'], limit: 1 })).rows[0],
  };
}

describe('the "needs signing in again" request is a one-off request', () => {
  it('is one notice and nothing beside it, however many passes say it', async () => {
    const w = world();
    w.set([dead()]);
    await w.notices.reconcile();
    await w.notices.reconcile();
    const key = endedEntry('claude-4', 3);
    expect(await w.open(key)).toMatchObject({
      title: expect.stringContaining('claude-4'),
      urgency: ENDED_BLOCKING_URGENCY,
    });
    expect((await w.asks.find({ state: ['open'], limit: 50 })).rows).toHaveLength(1);
  });

  it('leaves the twin an older build made (an ordinary item) and keeps the request itself; a second start writes nothing', async () => {
    const w = world();
    w.set([dead()]);
    await w.notices.reconcile();
    const key = endedEntry('claude-4', 3);
    await w.twin(key);
    const before = await w.asks.show((await w.open(key))?.id as never);
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(key))).toBeDefined();
    const after = await w.asks.show((await w.open(key))?.id as never);
    expect(after).toEqual(before);
    await w.notices.reconcile();
    expect(await w.asks.show(after?.id as never)).toEqual(before);
  });

  it('closes the request with the notice when the login works again', async () => {
    const w = world();
    w.set([dead()]);
    await w.notices.reconcile();
    w.set([alive()]);
    const result = await w.notices.reconcile();
    const key = endedEntry('claude-4', 3);
    expect(result.closed).toBe(1);
    expect(await w.open(key)).toBeUndefined();
    expect(await w.open(oneOffKey(key))).toBeUndefined();
  });

  it('finds it after the owner dismissed the notice, and closes it when the login works again', async () => {
    const w = world();
    w.set([dead()]);
    await w.notices.reconcile();
    const key = endedEntry('claude-4', 3);
    const notice = await w.open(key);
    await w.twin(key);
    await w.asks.close(notice?.id as never, { reason: 'dismissed' }, { requestId: 'dismiss-notice' });
    // the login is still ended and only the twin is left to say it: it stays
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(key))).toBeDefined();
    // restart: a new service reads the same asks and the same memory
    w.set([alive()]);
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(key))).toBeUndefined();
  });

  const waited = (...waiters: string[]): LoginNoticeRow => ({ ...dead(), waiting: waiters.length, waiters });

  it('put away, it comes back once for each ferret that starts to wait for the login, and for nothing else', async () => {
    const w = world();
    const key = endedEntry('claude-4', 3);
    const look = async (row: LoginNoticeRow) => {
      w.set([row]);
      await w.notices.reconcile();
      return (await w.open(key)) !== undefined;
    };
    const putAway = async (id: string) =>
      await w.asks.close((await w.open(key))?.id as never, { reason: 'dismissed' }, { requestId: id });
    expect(await look(waited('api-fix'))).toBe(true);
    await putAway('away-1');
    // the same one, nobody, the same one again, and a look that could not read the ferrets: he knows of it
    expect(await look(waited('api-fix'))).toBe(false);
    expect(await look(waited())).toBe(false);
    expect(await look(waited('api-fix'))).toBe(false);
    expect(await look({ ...dead(), waiting: 0 })).toBe(false);
    expect(await look(waited('api-fix'))).toBe(false);
    // another one in its place: as many as before, and still he is asked, once
    expect(await look(waited('docs-fix'))).toBe(true);
    expect((await w.notices.reconcile()).raised).toBe(0);
    expect((await w.asks.find({ state: ['open'], limit: 50 })).rows).toHaveLength(1);
    // one that came while it stood there was in its words: put away, it is quiet for all three
    expect(await look(waited('docs-fix', 'ci-fix'))).toBe(true);
    await putAway('away-2');
    expect(await look(waited('api-fix', 'docs-fix', 'ci-fix'))).toBe(false);
    // a new sign-in that ends is a new request, whoever waits
    w.set([alive()]);
    await w.notices.reconcile();
    w.set([{ ...waited('api-fix'), signInCounter: 5, ended: { ...(dead().ended as object), signIn: 5 } as never }]);
    await w.notices.reconcile();
    expect(await w.open(endedEntry('claude-4', 5))).toBeDefined();
  });

  it('put away, a restart alone does not bring it back, not even when the first look cannot read the ferrets', async () => {
    const w = world();
    const key = endedEntry('claude-4', 3);
    w.set([waited('api-fix', 'docs-fix')]);
    await w.notices.reconcile();
    await w.asks.close((await w.open(key))?.id as never, { reason: 'dismissed' }, { requestId: 'away' });
    const fresh = w.restarted();
    w.set([{ ...dead(), waiting: 0 }]);
    await fresh.reconcile();
    w.set([waited('api-fix', 'docs-fix')]);
    await fresh.reconcile();
    await fresh.reconcile();
    expect(await w.open(key)).toBeUndefined();
    w.set([waited('api-fix', 'docs-fix', 'ci-fix')]);
    await fresh.reconcile();
    expect(await w.open(key)).toBeDefined();
  });

  it('finishes a close that stopped half way: the notice closed, the agenda still open', async () => {
    const w = world();
    w.set([dead()]);
    await w.notices.reconcile();
    const key = endedEntry('claude-4', 3);
    const notice = await w.open(key);
    await w.twin(key);
    // the crash: the notice was withdrawn, the request was not, and the login works again
    await w.asks.close(notice?.id as never, { reason: 'withdrawn' }, { requestId: 'close-notice' });
    w.set([alive()]);
    const result = await w.notices.reconcile();
    expect(result.closed).toBe(0);
    expect(await w.open(oneOffKey(key))).toBeUndefined();
  });

  it('names the login, the one thing to do, and how many ferrets wait', async () => {
    const w = world();
    w.set([{ ...dead(), label: 'Work Claude', waiting: 2 }]);
    await w.notices.reconcile();
    const said = await w.asks.show((await w.open(endedEntry('claude-4', 3)))?.id as never);
    expect(said?.title).toBe('Work Claude needs signing in again');
    expect(said?.why).toBe('Sign it in again in Settings › Logins. 2 ferrets are waiting for it.');
    // a login with no label is named by its id, and with none waiting it names only the one thing to do
    const bare = world();
    bare.set([dead()]);
    await bare.notices.reconcile();
    const plain = await bare.asks.show((await bare.open(endedEntry('claude-4', 3)))?.id as never);
    expect(plain?.title).toBe('claude-4 needs signing in again');
    expect(plain?.why).toBe('Sign it in again in Settings › Logins.');
  });

  it("a login kept in the person's terminal says to sign in THERE", async () => {
    const w = world();
    w.set([{ ...dead(), terminal: true, waiting: 2 }]);
    await w.notices.reconcile();
    const said = await w.asks.show((await w.open(endedEntry('claude-4', 3)))?.id as never);
    expect(said?.why).toBe(
      'Sign in again in your terminal: run claude there and sign in. 2 ferrets are waiting for it.',
    );
    expect(said?.why).not.toContain('Settings');
  });

  it('closes the request of an older sign-in, keeps the current one, and never touches a key it did not make', async () => {
    const w = world();
    w.set([dead(2)]);
    await w.notices.reconcile();
    await w.twin(endedEntry('claude-4', 2));
    // the login was signed in and ended again while the request of sign-in 2 was still open
    w.set([dead(5)]);
    await w.notices.reconcile();
    // a request of a login that was not read, and a key that is no sign-in's
    await w.asks.oneOff?.({ key: endedEntry('gone-login', 1), title: 't', premise: 'p', after: 'a' });
    await w.asks.oneOff?.({ key: 'logins.login-ended:not-an-entry', title: 't', premise: 'p', after: 'a' });
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(endedEntry('claude-4', 2)))).toBeUndefined();
    expect(await w.open(endedEntry('claude-4', 2))).toBeUndefined();
    expect(await w.open(endedEntry('claude-4', 5))).toBeDefined();
    expect(await w.open(oneOffKey(endedEntry('gone-login', 1)))).toBeDefined();
    expect(await w.open(oneOffKey('logins.login-ended:not-an-entry'))).toBeDefined();
  });

  it('closes a stale request only when the login still says so when the close comes, and keeps it on a read that fails', async () => {
    const w = world();
    w.set([dead(3)]);
    await w.notices.reconcile();
    const key = endedEntry('claude-4', 3);
    await w.twin(key);
    // the pass read the login at sign-in 4 (so sign-in 3's request looks stale) but by the close the login says 3 is its ended one again
    w.set([dead(4)]);
    w.afterFirstRead([dead(3)]);
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(key))).toBeDefined();
    // a read that fails at the close is "not known": the request stays
    w.afterFirstRead('down');
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(key))).toBeDefined();
    // and when the login still says sign-in 4 at the close, the request of 3 closes
    w.afterFirstRead([dead(4)]);
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(key))).toBeUndefined();
  });

  it('says once that the sweep failed, and skips it when the pass was aborted', async () => {
    const w = world();
    w.set([dead()]);
    const broken = new LoginNotices({
      asks: () =>
        new Proxy(w.asks, {
          get: (target, name) =>
            name === 'find'
              ? async (query: Parameters<AsksApiV2['find']>[0]) => {
                  if (query.keyPrefix !== undefined) throw new Error('asks is down');
                  return await target.find(query);
                }
              : (Reflect.get(target, name) as unknown),
        }),
      reader: { rows: async () => [dead()] },
      memory: { read: async () => EMPTY, write: async () => undefined },
      nowMs: () => T0,
      warn: message => w.warnings.push(message),
    });
    await broken.reconcile();
    await broken.reconcile();
    expect(w.warnings).toEqual(['the login requests could not be swept']);
    const controller = new AbortController();
    controller.abort();
    await w.notices.reconcile(controller.signal);
    expect(w.warnings).toHaveLength(1);
  });
});

describe('a login label cut for the title never splits a character or a word', () => {
  const EMOJI = '😀';
  // The title is "<label> needs signing in again": the label takes 27 characters, cut at a word.
  for (const [name, label] of [
    ['the cut falls just after the emoji', `${'a'.repeat(26)}${EMOJI}`],
    ['the cut falls inside the emoji', `${'a'.repeat(27)}${EMOJI}`],
    ['the label is many words', 'Work Claude on the shared team subscription for the night builds'],
  ] as const) {
    it(`raises the notice when ${name}`, async () => {
      const w = world();
      w.set([{ ...dead(), label }]);
      await w.notices.reconcile();
      const key = endedEntry('claude-4', 3);
      const open = await w.open(key);
      expect(open).toBeDefined();
      expect(w.warnings).toEqual([]);
      const shown = await w.asks.show(open?.id as never);
      expect(shown?.title.endsWith(' needs signing in again')).toBe(true);
      expect(shown?.title.length).toBeLessThanOrEqual(50);
      // The whole name is the first line of the details, so two logins that differ only at the end stay apart.
      expect(shown?.context?.split('\n')[0]).toBe(`Sign-in: ${label}`);
      expect(shown?.title.isWellFormed()).toBe(true);
    });
  }

  it('says the notice of a very long label and of a login with no label within the rules (the checker runs on every raise)', async () => {
    const w = world();
    const longest = 'Work Claude on the shared team subscription for the night builds '.repeat(8).trim();
    w.set([{ ...dead(3, 'claude-4'), label: longest }, { ...dead(1, 'x'.repeat(60)) }]);
    await w.notices.reconcile();
    expect(w.warnings).toEqual([]);
    const open = await w.open(endedEntry('claude-4', 3));
    expect((await w.asks.show(open?.id as never))?.context).toContain(longest);
  });
});
