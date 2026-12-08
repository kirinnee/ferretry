/**
 * P5: the "a login ended" notice and its reminders. A pass is a level read, so the cases are about repeats: a pass plus
 * a hint-driven pass is ONE item, a restore closes it, a dismissed one is never raised again, a reminder is said once.
 */
import { describe, expect, it } from 'bun:test';
import type { AsksApi, AskSummary, EntryId, SourceKey } from '@ferretry/core-asks/contract';
import { FakeAsks } from '@ferretry/core-asks/contract/testing';
import type { Instant } from '@ferretry/std';
import { LoginNotices, type LoginNoticeRow, endedEntry } from '../../../../daemon/lib/notices/index.ts';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-08T17:14:00.000Z');
const iso = (ms: number): Instant => new Date(ms).toISOString() as Instant;
const SOURCE = 'daemon' as SourceKey;

const dead = (over: Partial<LoginNoticeRow> = {}): LoginNoticeRow => ({
  id: 'claude-4',
  signInCounter: 3,
  ended: { signIn: 3, reason: 'time_limit', since: iso(T0) },
  moved: { count: 5, targets: ['claude-2', 'claude-3'] },
  waiting: 2,
  ...over,
});
const alive = (over: Partial<LoginNoticeRow> = {}): LoginNoticeRow => ({
  id: 'claude-4',
  signInCounter: 4,
  ...over,
});

function world(initial: readonly LoginNoticeRow[], asks: AsksApi | null = new FakeAsks()) {
  let rows = initial;
  let now = T0;
  const warnings: string[] = [];
  const notices = new LoginNotices({
    asks: () => asks ?? undefined,
    reader: { rows: async () => rows },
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
    expect(items[0]?.subject).toBe('claude-4 needs signing in again — 5 moved to claude-2, claude-3; 2 waiting');
    expect(items[0]?.entry).toBe(endedEntry('claude-4', 3) as EntryId);
    expect(items[0]?.blocking).toBe(true);
  });

  it('is edited in place when the counts change, never duplicated', async () => {
    const w = world([dead({ waiting: 4, moved: { count: 3, targets: ['claude-2'] } })]);
    await w.notices.reconcile();
    w.set([dead({ waiting: 2, moved: { count: 5, targets: ['claude-2', 'claude-3'] } })]);
    await w.notices.reconcile();
    const items = await w.items();
    expect(items).toHaveLength(1);
    expect(items[0]?.subject).toBe('claude-4 needs signing in again — 5 moved to claude-2, claude-3; 2 waiting');
  });

  it('writes nothing when a pass changes nothing', async () => {
    const asks = new FakeAsks();
    const w = world([dead()], asks);
    await w.notices.reconcile();
    const before = asks.boardWrites;
    await w.notices.reconcile();
    expect(asks.boardWrites).toBe(before);
  });

  it('says no counts when none moved and none wait', async () => {
    const w = world([dead({ moved: undefined, waiting: undefined })]);
    await w.notices.reconcile();
    expect((await w.items())[0]?.subject).toBe('claude-4 needs signing in again');
  });

  it('uses the label when the login has one', async () => {
    const w = world([dead({ label: 'Work Claude', moved: undefined, waiting: undefined })]);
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
    expect(closed[0]?.subject).toBe('claude-4 is signed in again — 2 resumed');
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
