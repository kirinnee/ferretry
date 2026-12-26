/**
 * The "<login> needs signing in again" request is a ONE-OFF request (E7a, PR 3520): beside its notice it has its own small topic and
 * agenda, found by the sign-in's key (`oneOffKey(endedEntry)`), closed when that sign-in is no longer the login's ended one, and found
 * again after a restart by the start of its key whatever became of its notice.
 */
import { describe, expect, it } from 'bun:test';
import { type AsksApiV2, type OneOffInput, oneOffKey } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withOneOff } from '@ferretry/core-asks/contract/v2/testing';
import type { Instant } from '@ferretry/std';
import type { NoticesState } from '../../../../contract/index.ts';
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

function world(options: { oneOff?: 'fails' | 'absent' } = {}) {
  const store = new StubAsksV2Store();
  const view = withOneOff(store.view('logins'));
  const made: OneOffInput[] = [];
  const asks = new Proxy(view, {
    get: (target, name) => {
      if (name === 'oneOff')
        return options.oneOff === 'absent'
          ? undefined
          : async (input: OneOffInput) => {
              made.push(input);
              if (options.oneOff === 'fails') throw new Error('no topics');
              return await (target.oneOff as NonNullable<AsksApiV2['oneOff']>)(input);
            };
      const value = Reflect.get(target, name) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as AsksApiV2;
  let rows: readonly LoginNoticeRow[] = [];
  /** What every read after the first says (the login moved on while a pass ran); `'down'` is a read that fails. */
  let later: readonly LoginNoticeRow[] | 'down' | undefined;
  let reads = 0;
  let kept: NoticesState = EMPTY;
  const warnings: string[] = [];
  const notices = new LoginNotices({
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
  return {
    asks,
    made,
    notices,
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
  it('makes its own small topic and agenda by the sign-in key, once however many passes say it', async () => {
    const w = world();
    w.set([dead()]);
    await w.notices.reconcile();
    await w.notices.reconcile();
    const key = endedEntry('claude-4', 3);
    expect(w.made.map(made => made.key)).toEqual([key, key]);
    expect(w.made[0]).toMatchObject({ title: expect.stringContaining('claude-4'), urgency: 2 });
    expect(await w.open(key)).toBeDefined();
    expect(await w.open(oneOffKey(key))).toBeDefined();
    expect((await w.asks.find({ keyPrefix: oneOffKey('logins.'), state: ['open'] })).rows).toHaveLength(1);
  });

  it('keeps the notice when no topic can be made, and tries again on the next pass', async () => {
    const failing = world({ oneOff: 'fails' });
    failing.set([dead()]);
    expect((await failing.notices.reconcile()).raised).toBe(1);
    expect(await failing.open(endedEntry('claude-4', 3))).toBeDefined();
    expect(await failing.open(oneOffKey(endedEntry('claude-4', 3)))).toBeUndefined();
    const bare = world({ oneOff: 'absent' });
    bare.set([dead()]);
    expect((await bare.notices.reconcile()).raised).toBe(1);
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
    await w.asks.close(notice?.id as never, { reason: 'dismissed' }, { requestId: 'dismiss-notice' });
    // the login is still ended: the request is still the owner's to see
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(key))).toBeDefined();
    // restart: a new service reads the same asks and the same memory
    w.set([alive()]);
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(key))).toBeUndefined();
  });

  it('finishes a close that stopped half way: the notice closed, the agenda still open', async () => {
    const w = world();
    w.set([dead()]);
    await w.notices.reconcile();
    const key = endedEntry('claude-4', 3);
    const notice = await w.open(key);
    // the crash: the notice was withdrawn, the request was not, and the login works again
    await w.asks.close(notice?.id as never, { reason: 'withdrawn' }, { requestId: 'close-notice' });
    w.set([alive()]);
    const result = await w.notices.reconcile();
    expect(result.closed).toBe(0);
    expect(await w.open(oneOffKey(key))).toBeUndefined();
  });

  it('gives the agenda item its own words: "Sign in <login> again", the one thing to do, and how many ferrets wait; the notice keeps its title', async () => {
    const w = world();
    w.set([{ ...dead(), label: 'Work Claude', waiting: 2 }]);
    await w.notices.reconcile();
    const key = endedEntry('claude-4', 3);
    expect(w.made[0]?.title).toBe('Sign in Work Claude again');
    expect(w.made[0]?.premise).toBe('Sign it in again in Settings › Logins. 2 ferrets are waiting for it.');
    const notice = await w.asks.show((await w.open(key))?.id as never);
    expect(notice?.title).toBe('Work Claude needs signing in again');
    // a login with no label is named by its id, and with none waiting the premise names only the one thing to do
    const bare = world();
    bare.set([dead()]);
    await bare.notices.reconcile();
    expect(bare.made[0]?.title).toBe('Sign in claude-4 again');
    expect(bare.made[0]?.premise).toBe('Sign it in again in Settings › Logins.');
  });

  it('a login kept in the person\'s terminal: the agenda item keeps the title "Sign in <login> again" and its premise says to sign in THERE', async () => {
    const w = world();
    w.set([{ ...dead(), terminal: true, waiting: 2 }]);
    await w.notices.reconcile();
    expect(w.made[0]?.title).toBe('Sign in claude-4 again');
    expect(w.made[0]?.premise).toBe(
      'Sign in again in your terminal: run claude there and sign in. 2 ferrets are waiting for it.',
    );
    expect(w.made[0]?.premise).not.toContain('Settings');
  });

  it('still finds and closes an item that carries the OLD title when the login works again', async () => {
    const w = world();
    w.set([dead()]);
    const key = endedEntry('claude-4', 3);
    // an item made before the new words: the old title, the same key
    await w.asks.oneOff?.({
      key,
      title: 'claude-4 needs signing in again',
      premise: 'Sign it in again in Settings › Logins.',
      after: 'Nothing happens until you sign this login in again; Ferretry closes this when it works again.',
    });
    expect(await w.open(oneOffKey(key))).toBeDefined();
    w.set([alive()]);
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(key))).toBeUndefined();
  });

  it('closes the request of an older sign-in, keeps the current one, and never touches a key it did not make', async () => {
    const w = world();
    w.set([dead(2)]);
    await w.notices.reconcile();
    // the login was signed in and ended again while the request of sign-in 2 was still open
    w.set([dead(5)]);
    await w.notices.reconcile();
    // a request of a login that was not read, and a key that is no sign-in's
    await w.asks.oneOff?.({ key: endedEntry('gone-login', 1), title: 't', premise: 'p', after: 'a' });
    await w.asks.oneOff?.({ key: 'logins.login-ended:not-an-entry', title: 't', premise: 'p', after: 'a' });
    await w.notices.reconcile();
    expect(await w.open(oneOffKey(endedEntry('claude-4', 2)))).toBeUndefined();
    expect(await w.open(oneOffKey(endedEntry('claude-4', 5)))).toBeDefined();
    expect(await w.open(oneOffKey(endedEntry('gone-login', 1)))).toBeDefined();
    expect(await w.open(oneOffKey('logins.login-ended:not-an-entry'))).toBeDefined();
  });

  it('closes a stale request only when the login still says so when the close comes, and keeps it on a read that fails', async () => {
    const w = world();
    w.set([dead(3)]);
    await w.notices.reconcile();
    const key = endedEntry('claude-4', 3);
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
    it(`raises the notice and its topic when ${name}`, async () => {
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
      expect(w.made[0]?.title.isWellFormed()).toBe(true);
      expect(await w.open(oneOffKey(key))).toBeDefined();
      // The one-off's own details hold the whole label too (StubAsksV2 has checked every word of the raise by now).
      expect(w.made[0]?.context).toContain(`Sign-in: ${label}`);
    });
  }

  it('says the notice of a very long label and of a login with no label within the rules (the checker runs on every raise)', async () => {
    const w = world();
    const longest = 'Work Claude on the shared team subscription for the night builds '.repeat(8).trim();
    w.set([{ ...dead(3, 'claude-4'), label: longest }, { ...dead(1, 'x'.repeat(60)) }]);
    await w.notices.reconcile();
    expect(w.warnings).toEqual([]);
    expect(await w.open(endedEntry('claude-4', 3))).toBeDefined();
    expect(w.made[0]?.context).toContain(longest);
  });
});
