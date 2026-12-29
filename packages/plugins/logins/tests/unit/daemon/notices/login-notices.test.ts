/**
 * P5: the "a login ended" notice and its reminders. A pass is a level read, so the cases are about repeats: a pass plus
 * a hint-driven pass is ONE item, a restore closes it, a dismissed one is never raised again, a reminder is said once.
 */
import { describe, expect, it } from 'bun:test';
import type { AsksApiV2, AskId } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { Instant } from '@ferretry/std';
import type { NoticesState } from '../../../../contract/index.ts';
import { ENDED_BLOCKING_URGENCY, ENDED_QUIET_URGENCY } from '../../../../contract/ended-urgency.ts';
import {
  LoginNotices,
  type LoginNoticeRow,
  type NoticeMemoryStore,
  endedEntry,
} from '../../../../daemon/lib/notices/index.ts';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-08T17:14:00.000Z');
const iso = (ms: number): Instant => new Date(ms).toISOString() as Instant;

const dead = (over: Partial<LoginNoticeRow> = {}): LoginNoticeRow => ({
  id: 'claude-4',
  signInCounter: 3,
  ended: { signIn: 3, reason: 'time_limit', since: iso(T0) },
  waiting: 2,
  ...over,
});
const alive = (over: Partial<LoginNoticeRow> = {}): LoginNoticeRow => ({
  id: 'claude-4',
  signInCounter: 4,
  ...over,
});

class FakeMemory implements NoticeMemoryStore {
  state: NoticesState = { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} };
  async read() {
    return this.state;
  }
  async write(next: NoticesState) {
    this.state = next;
  }
}

/** One item of the machine agenda as a test reads it: the ask with its raise key. */
interface Item {
  readonly id: AskId;
  readonly key: string;
  readonly title: string;
  readonly why: string;
  readonly type: string;
  readonly urgency: number;
  readonly state: string;
}

/** A property of a stub view, bound to it (a view keeps private state, so a proxy must call it on the view itself). */
const bound = (target: AsksApiV2, name: string | symbol): unknown => {
  const value = Reflect.get(target, name) as unknown;
  return typeof value === 'function' ? value.bind(target) : value;
};

const CLOSED = ['answered', 'dismissed', 'archived'] as const;

/** Every item on the machine agenda in these states, read the way a person would: find, then show each. */
async function itemsOf(asks: AsksApiV2, state: 'open' | 'closed'): Promise<readonly Item[]> {
  const page = await asks.find({ in: 'machine-own', state: state === 'open' ? ['open'] : [...CLOSED], limit: 200 });
  const full = await Promise.all(page.rows.map(async row => await asks.show(row.id)));
  return full.flatMap(each =>
    // the one-off request of a sign-in (its own small topic) is not a notice: the tests below read the notices
    each === undefined || each.raiseKey?.startsWith('oneoff:') === true
      ? []
      : [
          {
            id: each.id,
            key: each.raiseKey ?? '',
            title: each.title,
            why: each.why,
            type: each.type,
            urgency: each.urgency,
            state: each.state,
          },
        ],
  );
}

function world(
  initial: readonly LoginNoticeRow[],
  asks: AsksApiV2 | null = new StubAsksV2Store().view('logins'),
  options: { memory?: NoticeMemoryStore; subscriptionReminders?: boolean } = {},
) {
  let rows = initial;
  let now = T0;
  const warnings: string[] = [];
  const notices = new LoginNotices({
    asks: () => asks ?? undefined,
    reader: { rows: async () => rows },
    memory: options.memory ?? new FakeMemory(),
    subscriptionReminders: options.subscriptionReminders ?? true,
    nowMs: () => now,
    warn: message => warnings.push(message),
  });
  return {
    asks,
    notices,
    warnings,
    set: (next: readonly LoginNoticeRow[]) => (rows = next),
    at: (ms: number) => (now = ms),
    items: async (state: 'open' | 'closed' = 'open') => (asks ? await itemsOf(asks, state) : []),
  };
}

/** The owner clears an item: the Agenda's transport acts for `host`. */
async function dismiss(store: StubAsksV2Store, item: Item | undefined): Promise<void> {
  if (item === undefined) throw new Error('no item to dismiss');
  await store.view('agenda').answer(item.id, { effect: 'dismiss' }, { requestId: `dismiss-${item.id}`, by: 'host' });
}

describe('the ended notice', () => {
  it('a pass and then a hint-driven pass leave exactly one item, worded as the plan says', async () => {
    const w = world([dead()]);
    await w.notices.reconcile();
    await w.notices.reconcile();
    const items = await w.items();
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe('claude-4 needs signing in again');
    expect(items[0]?.why).toBe('Sign it in again in Settings › Logins. 2 ferrets are waiting for it.');
    expect(items[0]?.key).toBe(endedEntry('claude-4', 3));
    expect(items[0]?.key.startsWith('logins.')).toBe(true);
    expect(items[0]?.urgency).toBe(2);
    expect(items[0]?.type).toBe('notice');
  });

  it("a login kept in the person's terminal is ONE item that says to sign in THERE, not from Settings, and closes by itself when it works", async () => {
    const w = world([dead({ terminal: true, waiting: 3 })]);
    await w.notices.reconcile();
    await w.notices.reconcile();
    const items = await w.items();
    expect(items).toHaveLength(1);
    expect(items[0]?.why).toBe(
      'Sign in again in your terminal: run claude there and sign in. 3 ferrets are waiting for it.',
    );
    expect(items[0]?.why).not.toContain('Settings');
    w.set([alive({ terminal: true })]);
    await w.notices.reconcile();
    expect(await w.items()).toHaveLength(0);
  });

  it('is edited in place when the counts change, never duplicated', async () => {
    const w = world([dead({ waiting: 4 })]);
    await w.notices.reconcile();
    const [first] = await w.items();
    w.set([dead({ waiting: 2 })]);
    await w.notices.reconcile();
    const items = await w.items();
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe(first?.id as AskId);
    expect(items[0]?.why).toContain('2 ferrets are waiting for it');
  });

  it('an ended login nobody waits for is QUIET (below the blocking urgency, so no window), and the same item is raised in place the moment a ferret waits', async () => {
    const w = world([dead({ waiting: 0 })]);
    await w.notices.reconcile();
    const [quiet] = await w.items();
    expect(quiet?.urgency).toBe(ENDED_QUIET_URGENCY);
    expect(quiet?.urgency).toBeLessThan(ENDED_BLOCKING_URGENCY);
    w.set([dead({ waiting: 1 })]);
    await w.notices.reconcile();
    const items = await w.items();
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe(quiet?.id as AskId);
    expect(items[0]?.urgency).toBe(ENDED_BLOCKING_URGENCY);
    // The login works again: the one Request goes away by itself (nothing is left open, quiet or blocking).
    w.set([alive()]);
    await w.notices.reconcile();
    expect(await w.items()).toHaveLength(0);
  });

  it('an ended login whose ferrets could not be counted is LOUD: not known is not none', async () => {
    const w = world([dead({ waiting: undefined })]);
    await w.notices.reconcile();
    expect((await w.items())[0]?.urgency).toBe(ENDED_BLOCKING_URGENCY);
  });

  it('writes nothing when a pass changes nothing', async () => {
    const store = new StubAsksV2Store();
    const w = world([dead()], store.view('logins'));
    await w.notices.reconcile();
    const before = store.version;
    await w.notices.reconcile();
    expect(store.version).toBe(before);
  });

  it('says no count when none wait', async () => {
    const w = world([dead({ waiting: undefined })]);
    await w.notices.reconcile();
    expect((await w.items())[0]?.title).toBe('claude-4 needs signing in again');
    expect((await w.items())[0]?.why).toBe('Sign it in again in Settings › Logins.');
  });

  it('uses the label when the login has one', async () => {
    const w = world([dead({ label: 'Work Claude', waiting: undefined })]);
    await w.notices.reconcile();
    expect((await w.items())[0]?.title).toBe('Work Claude needs signing in again');
  });

  it('closes on restore, saying how many waited and that they go on from their chat, never by themselves', async () => {
    const w = world([dead()]);
    await w.notices.reconcile();
    w.set([alive()]);
    const result = await w.notices.reconcile();
    expect(result.closed).toBe(1);
    expect(await w.items()).toHaveLength(0);
    const closed = await w.items('closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]?.title).toBe('claude-4 is signed in again');
    expect(closed[0]?.why).toBe('2 ferrets waited for it. Open their chats and press Go on, or send a message.');
  });

  it('a second death after a restore is a new sign-in number and so a new item', async () => {
    const w = world([dead()]);
    await w.notices.reconcile();
    w.set([alive()]);
    await w.notices.reconcile();
    w.set([dead({ signInCounter: 4, ended: { signIn: 4, reason: 'revoked', since: iso(T0 + DAY) } })]);
    await w.notices.reconcile();
    const open = await w.items();
    expect(open).toHaveLength(1);
    expect(open[0]?.key).toBe(endedEntry('claude-4', 4));
  });

  it('an item the owner dismissed is not raised again while the level holds', async () => {
    const store = new StubAsksV2Store();
    const w = world([dead()], store.view('logins'));
    await w.notices.reconcile();
    const [item] = await w.items();
    await dismiss(store, item);
    await w.notices.reconcile();
    await w.notices.reconcile();
    expect(await w.items()).toHaveLength(0);
  });

  it('leaves the item alone when the login is simply not in the read (absence is not a restore)', async () => {
    const w = world([dead()]);
    await w.notices.reconcile();
    w.set([]);
    await w.notices.reconcile();
    expect(await w.items()).toHaveLength(1);
  });

  it('one login failing does not stop the next', async () => {
    const real = new StubAsksV2Store().view('logins');
    const asks = new Proxy(real, {
      get: (target, name) =>
        name === 'raise'
          ? async (...args: Parameters<AsksApiV2['raise']>) => {
              if (args[1].raiseKey === endedEntry('bad', 1)) throw new Error('board refused');
              return await target.raise(...args);
            }
          : bound(target, name),
    });
    const w = world([dead({ id: 'bad', ended: { signIn: 1, reason: 'time_limit', since: iso(T0) } }), dead()], asks);
    await w.notices.reconcile();
    expect(await w.items()).toHaveLength(1);
    expect(w.warnings).toHaveLength(1);
  });

  it('does nothing when Asks is off', async () => {
    const w = world([dead()], null);
    expect(await w.notices.reconcile()).toEqual({ raised: 0, closed: 0, reminded: 0 });
  });

  it('a repeated pass replays: the same words are one ask however often they are stated, and a raise after a close is a NEW ask', async () => {
    const store = new StubAsksV2Store();
    const w = world([dead()], store.view('logins'));
    for (const _ of [1, 2, 3]) await w.notices.reconcile();
    const [first] = await w.items();
    expect(await w.items()).toHaveLength(1);
    // The owner clears it; the same sign-in is settled and never raised again…
    await dismiss(store, first);
    await w.notices.reconcile();
    expect(await w.items()).toHaveLength(0);
    // …but a later sign-in that ends is its own key and so its own ask, never a replay of the closed one.
    w.set([dead({ signInCounter: 4, ended: { signIn: 4, reason: 'revoked', since: iso(T0 + DAY) } })]);
    await w.notices.reconcile();
    const [second] = await w.items();
    expect(second?.id).not.toBe(first?.id as AskId);
  });
});

describe('the reminders', () => {
  const sub = (signedInAt: number) => alive({ signedInAt: iso(signedInAt) });

  it('a Claude subscription login: nothing before T-3 d, one reminder at T-3 d, never a second', async () => {
    const w = world([sub(T0)]);
    w.at(T0 + 23 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(0);
    w.at(T0 + 24 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(1);
    w.at(T0 + 25 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(0);
    const items = await w.items();
    expect(items).toHaveLength(1);
    expect(items[0]?.type).toBe('notice');
    expect(items[0]?.title).toBe("claude-4's sign-in ends soon");
    expect(items[0]?.why).toContain('Sign it in again before Mon, Jan 4,');
  });

  it('a token login: nothing before T-14 d, one reminder at T-14 d, never a second', async () => {
    const w = world([alive({ tokenIssuedAt: iso(T0) })]);
    w.at(T0 + 350 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(0);
    w.at(T0 + 351 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(1);
    w.at(T0 + 360 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(0);
    expect((await w.items())[0]?.title).toBe("claude-4's token ends soon");
    expect((await w.items())[0]?.why).toContain('Make a new token before');
  });

  it('a dismissed reminder is not said again', async () => {
    const store = new StubAsksV2Store();
    const w = world([sub(T0)], store.view('logins'));
    w.at(T0 + 25 * DAY);
    await w.notices.reconcile();
    const [item] = await w.items();
    await dismiss(store, item);
    expect((await w.notices.reconcile()).reminded).toBe(0);
    expect(await w.items()).toHaveLength(0);
  });

  it('signing in again (a new counter) earns a new reminder later', async () => {
    const w = world([sub(T0)]);
    w.at(T0 + 25 * DAY);
    await w.notices.reconcile();
    w.set([alive({ signInCounter: 5, signedInAt: iso(T0 + 26 * DAY) })]);
    w.at(T0 + 50 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(1);
  });

  it('an ended login gets the ended notice, not a reminder', async () => {
    const w = world([dead({ signedInAt: iso(T0) })]);
    w.at(T0 + 25 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(0);
  });

  it('a login the reader gave no sign-in time gets no subscription reminder (a Codex login)', async () => {
    const w = world([alive()]);
    w.at(T0 + 40 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(0);
  });
});

describe('review 1 fixes', () => {
  it('H1: a dismissed notice stays dismissed after the agenda has dropped the closed item', async () => {
    const store = new StubAsksV2Store();
    const real = store.view('logins');
    const w = world([dead()], real);
    await w.notices.reconcile();
    await dismiss(store, (await w.items())[0]);
    // The agenda forgets its closed items; Logins own memory still knows it said this sign-in.
    const forgetful = new Proxy(real, {
      get: (target, name) =>
        name === 'find'
          ? async (...args: Parameters<AsksApiV2['find']>) => {
              const page = await target.find(...args);
              return { ...page, rows: page.rows.filter(row => row.state === 'open') };
            }
          : bound(target, name),
    });
    const memory = new FakeMemory();
    memory.state = { ...memory.state, raised: { 'claude-4': 3 } };
    const after = world([dead()], forgetful, { memory });
    await after.notices.reconcile();
    await after.notices.reconcile();
    expect(await w.items()).toHaveLength(0);
  });

  it('H1: the memory is checked before any read of the key (a fresh agenda and a held record raises nothing)', async () => {
    const memory = new FakeMemory();
    memory.state = { ...memory.state, raised: { 'claude-4': 3 } };
    const w = world([dead()], new StubAsksV2Store().view('logins'), { memory });
    expect((await w.notices.reconcile()).raised).toBe(0);
    expect(await w.items()).toHaveLength(0);
  });

  it('H1: a later sign-in still raises after an earlier one was dismissed', async () => {
    const memory = new FakeMemory();
    memory.state = { ...memory.state, raised: { 'claude-4': 3 } };
    const w = world(
      [dead({ signInCounter: 4, ended: { signIn: 4, reason: 'revoked', since: iso(T0) } })],
      new StubAsksV2Store().view('logins'),
      { memory },
    );
    await w.notices.reconcile();
    expect((await w.items())[0]?.key).toBe(endedEntry('claude-4', 4));
  });

  it('M1: a pass reads only by one raise key, one row, in its own namespace, however many logins there are', async () => {
    const real = new StubAsksV2Store().view('logins');
    const queries: Array<Parameters<AsksApiV2['find']>[0]> = [];
    const asks = new Proxy(real, {
      get: (target, name) =>
        name === 'find'
          ? async (...args: Parameters<AsksApiV2['find']>) => {
              queries.push(args[0]);
              return await target.find(...args);
            }
          : bound(target, name),
    });
    const rows = ['a', 'b', 'c', 'd'].map(id => dead({ id, ended: { signIn: 1, reason: 'revoked', since: iso(T0) } }));
    const w = world(rows, asks);
    await w.notices.reconcile();
    await w.notices.reconcile();
    expect(queries.length).toBeGreaterThan(0);
    // one row by one key (its own, or its twin's), or (the sweep of its one-off requests) the start of a key of its own: twice a pass, however many logins there are
    const own = (key: string | undefined): boolean => key?.startsWith('logins.') === true;
    const swept = queries.filter(query => query.keyPrefix !== undefined);
    expect(swept).toHaveLength(4);
    expect(swept.every(query => own(query.keyPrefix?.replace(/^oneoff:/u, '')))).toBe(true);
    expect(
      queries
        .filter(query => query.keyPrefix === undefined)
        .every(query => query.limit === 1 && own(query.key?.replace(/^oneoff:/u, ''))),
    ).toBe(true);
  });

  it('M2: the subscription reminder is off unless switched on; the token reminder is not affected', async () => {
    const off = world([alive({ signedInAt: iso(T0) })], undefined, { subscriptionReminders: false });
    off.at(T0 + 25 * DAY);
    expect((await off.notices.reconcile()).reminded).toBe(0);
    const token = world([alive({ tokenIssuedAt: iso(T0) })], undefined, { subscriptionReminders: false });
    token.at(T0 + 360 * DAY);
    expect((await token.notices.reconcile()).reminded).toBe(1);
  });

  it('M2: the reminder is keyed by the sign-in time, so a re-sign-in with an unchanged counter earns a new one', async () => {
    const w = world([alive({ signInCounter: 4, signedInAt: iso(T0) })]);
    w.at(T0 + 25 * DAY);
    await w.notices.reconcile();
    w.set([alive({ signInCounter: 4, signedInAt: iso(T0 + 26 * DAY) })]);
    w.at(T0 + 52 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(1);
  });

  it('L1: a reminder is closed once its cause is gone (a new sign-in, or the login ended)', async () => {
    const w = world([alive({ signedInAt: iso(T0) })]);
    w.at(T0 + 25 * DAY);
    await w.notices.reconcile();
    expect(await w.items()).toHaveLength(1);
    w.set([alive({ signedInAt: iso(T0 + 24 * DAY) })]);
    await w.notices.reconcile();
    expect(await w.items()).toHaveLength(0);

    const ended = world([alive({ tokenIssuedAt: iso(T0) })]);
    ended.at(T0 + 360 * DAY);
    await ended.notices.reconcile();
    expect(await ended.items()).toHaveLength(1);
    ended.set([dead({ tokenIssuedAt: iso(T0) })]);
    await ended.notices.reconcile();
    expect((await ended.items()).map(item => item.key)).toEqual([endedEntry('claude-4', 3)]);
  });

  it('L3: an agenda that refuses the notice is warned about once, not every pass', async () => {
    const real = new StubAsksV2Store().view('logins');
    const asks = new Proxy(real, {
      get: (target, name) =>
        name === 'raise'
          ? async () => {
              throw new Error('full');
            }
          : bound(target, name),
    });
    const w = world([dead()], asks);
    await w.notices.reconcile();
    await w.notices.reconcile();
    await w.notices.reconcile();
    expect(w.warnings).toHaveLength(1);
  });
});
