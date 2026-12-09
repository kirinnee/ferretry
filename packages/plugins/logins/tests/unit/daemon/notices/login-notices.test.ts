/**
 * P5: the "a login ended" notice and its reminders. A pass is a level read, so the cases are about repeats: a pass plus
 * a hint-driven pass is ONE item, a restore closes it, a dismissed one is never raised again, a reminder is said once.
 */
import { describe, expect, it } from 'bun:test';
import type { AsksApi, AskSummary, EntryId, SourceKey } from '@ferretry/core-asks/contract';
import { FakeAsks } from '@ferretry/core-asks/contract/testing';
import type { Instant } from '@ferretry/std';
import type { NoticesState } from '../../../../contract/index.ts';
import {
  LoginNotices,
  type LoginNoticeRow,
  type NoticeMemoryStore,
  endedEntry,
} from '../../../../daemon/lib/notices/index.ts';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-08T17:14:00.000Z');
const iso = (ms: number): Instant => new Date(ms).toISOString() as Instant;
const SOURCE = 'daemon' as SourceKey;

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

function world(
  initial: readonly LoginNoticeRow[],
  asks: AsksApi | null = new FakeAsks(),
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
    items: async (state: 'open' | 'closed' = 'open') => (asks ? await asks.open({ source: SOURCE, state }) : []),
  };
}

async function dismiss(asks: FakeAsks, item: AskSummary | undefined): Promise<void> {
  if (item?.ferret === undefined) throw new Error('no item to dismiss');
  await asks.ownerDismiss({ ferret: item.ferret, id: item.id });
}

describe('the ended notice', () => {
  it('a pass and then a hint-driven pass leave exactly one item, worded as the plan says', async () => {
    const w = world([dead()]);
    await w.notices.reconcile();
    await w.notices.reconcile();
    const items = await w.items();
    expect(items).toHaveLength(1);
    expect(items[0]?.subject).toBe('claude-4 needs signing in again · 2 ferrets waiting');
    expect(items[0]?.entry).toBe(endedEntry('claude-4', 3) as EntryId);
    expect(items[0]?.blocking).toBe(true);
  });

  it('is edited in place when the counts change, never duplicated', async () => {
    const w = world([dead({ waiting: 4 })]);
    await w.notices.reconcile();
    w.set([dead({ waiting: 2 })]);
    await w.notices.reconcile();
    const items = await w.items();
    expect(items).toHaveLength(1);
    expect(items[0]?.subject).toBe('claude-4 needs signing in again · 2 ferrets waiting');
  });

  it('writes nothing when a pass changes nothing', async () => {
    const asks = new FakeAsks();
    const w = world([dead()], asks);
    await w.notices.reconcile();
    const before = asks.boardWrites;
    await w.notices.reconcile();
    expect(asks.boardWrites).toBe(before);
  });

  it('says no count when none wait', async () => {
    const w = world([dead({ waiting: undefined })]);
    await w.notices.reconcile();
    expect((await w.items())[0]?.subject).toBe('claude-4 needs signing in again');
  });

  it('uses the label when the login has one', async () => {
    const w = world([dead({ label: 'Work Claude', waiting: undefined })]);
    await w.notices.reconcile();
    expect((await w.items())[0]?.subject).toBe('Work Claude needs signing in again');
  });

  it('closes on restore, saying how many resumed', async () => {
    const asks = new FakeAsks();
    const w = world([dead()], asks);
    await w.notices.reconcile();
    w.set([alive()]);
    const result = await w.notices.reconcile();
    expect(result.closed).toBe(1);
    expect(await w.items()).toHaveLength(0);
    const closed = await w.items('closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]?.subject).toBe('claude-4 is signed in again · 2 ferrets resumed');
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
    expect(open[0]?.entry).toBe(endedEntry('claude-4', 4) as EntryId);
  });

  it('an item the owner dismissed is not raised again while the level holds', async () => {
    const asks = new FakeAsks();
    const w = world([dead()], asks);
    await w.notices.reconcile();
    const [item] = await w.items();
    await dismiss(asks, item);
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
    const asks = new FakeAsks();
    const real = asks.standing.bind(asks);
    asks.standing = async notice => {
      if (notice.entry === (endedEntry('bad', 1) as EntryId)) throw new Error('board refused');
      return await real(notice);
    };
    const w = world([dead({ id: 'bad', ended: { signIn: 1, reason: 'time_limit', since: iso(T0) } }), dead()], asks);
    await w.notices.reconcile();
    expect(await w.items()).toHaveLength(1);
    expect(w.warnings).toHaveLength(1);
  });

  it('does nothing when Asks is off', async () => {
    const w = world([dead()], null);
    expect(await w.notices.reconcile()).toEqual({ raised: 0, closed: 0, reminded: 0 });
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
    expect(items[0]?.kind).toBe('notice');
    expect(items[0]?.subject).toContain("claude-4's sign-in is expected to end around Mon, Jan 4, 2027");
  });

  it('a token login: nothing before T-14 d, one reminder at T-14 d, never a second', async () => {
    const w = world([alive({ tokenIssuedAt: iso(T0) })]);
    w.at(T0 + 350 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(0);
    w.at(T0 + 351 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(1);
    w.at(T0 + 360 * DAY);
    expect((await w.notices.reconcile()).reminded).toBe(0);
    expect((await w.items())[0]?.subject).toContain('1-year token expires around');
  });

  it('a dismissed reminder is not said again', async () => {
    const asks = new FakeAsks();
    const w = world([sub(T0)], asks);
    w.at(T0 + 25 * DAY);
    await w.notices.reconcile();
    const [item] = await w.items();
    await dismiss(asks, item);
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

/** An agenda that, like the real one, keeps only the newest `cap` closed items per board. */
class CappedAsks extends FakeAsks {
  constructor(private readonly cap: number) {
    super();
  }
  override async open(filter: Parameters<AsksApi['open']>[0]): Promise<readonly AskSummary[]> {
    const items = await super.open(filter);
    return filter.state === 'closed' ? items.slice(-this.cap) : items;
  }
}

describe('review 1 fixes', () => {
  it('H1: a dismissed notice stays dismissed after the agenda has dropped the closed item', async () => {
    const asks = new CappedAsks(2);
    const w = world([dead()], asks);
    await w.notices.reconcile();
    await dismiss(asks, (await w.items())[0]);
    // Three other items come and close: the dismissed one falls off the closed list.
    for (const n of [1, 2, 3]) {
      const ref = await asks.notify({
        source: SOURCE,
        ref: {},
        entry: `other:${n}` as EntryId,
        subject: `other ${n}`,
        why: 'x',
        raisedBy: { kind: 'daemon' },
        ferret: 'machine-agenda',
      });
      await asks.close(ref, 'withdrawn');
    }
    expect(
      (await asks.open({ source: SOURCE, state: 'closed' })).some(item => item.entry === endedEntry('claude-4', 3)),
    ).toBe(false);
    await w.notices.reconcile();
    await w.notices.reconcile();
    expect(await w.items()).toHaveLength(0);
  });

  it('H1: the memory is checked before any board read of the key (a fresh board and a held record raises nothing)', async () => {
    const memory = new FakeMemory();
    memory.state = { ...memory.state, raised: { 'claude-4': 3 } };
    const w = world([dead()], new FakeAsks(), { memory });
    expect((await w.notices.reconcile()).raised).toBe(0);
    expect(await w.items()).toHaveLength(0);
  });

  it('H1: a later sign-in still raises after an earlier one was dismissed', async () => {
    const memory = new FakeMemory();
    memory.state = { ...memory.state, raised: { 'claude-4': 3 } };
    const w = world(
      [dead({ signInCounter: 4, ended: { signIn: 4, reason: 'revoked', since: iso(T0) } })],
      new FakeAsks(),
      { memory },
    );
    await w.notices.reconcile();
    expect((await w.items())[0]?.entry).toBe(endedEntry('claude-4', 4) as EntryId);
  });

  it('M1: a pass reads only the machine agenda, twice, however many logins there are', async () => {
    const asks = new FakeAsks();
    const filters: Array<Parameters<AsksApi['open']>[0]> = [];
    const real = asks.open.bind(asks);
    asks.open = async filter => {
      filters.push(filter);
      return await real(filter);
    };
    const rows = ['a', 'b', 'c', 'd'].map(id => dead({ id, ended: { signIn: 1, reason: 'revoked', since: iso(T0) } }));
    const w = world(rows, asks);
    await w.notices.reconcile();
    expect(filters).toHaveLength(2);
    expect(filters.every(filter => filter.ferret === 'machine-agenda')).toBe(true);
    expect(filters.map(filter => filter.state).sort()).toEqual(['closed', 'open']);
  });

  it('M2: the subscription reminder is off unless switched on; the token reminder is not affected', async () => {
    const off = world([alive({ signedInAt: iso(T0) })], new FakeAsks(), { subscriptionReminders: false });
    off.at(T0 + 25 * DAY);
    expect((await off.notices.reconcile()).reminded).toBe(0);
    const token = world([alive({ tokenIssuedAt: iso(T0) })], new FakeAsks(), { subscriptionReminders: false });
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
    expect((await ended.items()).map(item => item.entry)).toEqual([endedEntry('claude-4', 3) as EntryId]);
  });

  it('L3: a board that refuses the notice is warned about once, not every pass', async () => {
    const asks = new FakeAsks();
    asks.standing = async () => {
      throw new Error('full');
    };
    const w = world([dead()], asks);
    await w.notices.reconcile();
    await w.notices.reconcile();
    await w.notices.reconcile();
    expect(w.warnings).toHaveLength(1);
  });
});
