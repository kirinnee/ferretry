/** Where a notice stands (counts, told, seen, old), and what a look and the one press for the old ones do. Over the real rules of the stand-in store. */
import { describe, expect, test } from 'bun:test';
import { type AskId, AskRefusedError, type AskRow, type RaiseInput, toldKey } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { type Instant, InstantSchema } from '@ferretry/std';
import { NOTICES, type NoticesFile, NoticesFileSchema } from '../../../contract/index.ts';
import { noticeAs, Notices, SEEN_KEPT } from '../../../daemon/lib/notices.ts';

const at = (value: string): Instant => InstantSchema.parse(value);
const SINCE = at('2026-12-27T17:00:00.000Z');

const row = (over: Partial<AskRow>): AskRow =>
  ({
    id: 'A1',
    ref: '^A1',
    type: 'notice',
    state: 'open',
    title: 'The oven is hot',
    urgency: 1,
    waiting: 'owner',
    about: { kind: 'machine' },
    raisedBy: 'daemon',
    raiser: 'warden',
    at: '2026-12-27T18:00:00.000Z',
    version: 1,
    ...over,
  }) as AskRow;
const file = (seen: NoticesFile['seen'] = {}): NoticesFile => ({ format: 1, since: SINCE, seen });

function world(start?: NoticesFile) {
  const store = new StubAsksV2Store();
  store.anyWords = true;
  let held = start;
  let writes = 0;
  let broken = false;
  const warnings: string[] = [];
  const notices = new Notices({
    store: {
      read: async () => {
        if (broken) throw new Error('the file is damaged');
        return held;
      },
      update: async change => {
        writes += 1;
        held = change(held);
      },
    },
    asks: store.view('agenda'),
    now: () => SINCE,
    warn: message => void warnings.push(message),
  });
  let n = 0;
  const raise = async (by: string, raiseKey: string, over: Partial<RaiseInput> = {}, standing = false) => {
    n += 1;
    const input = { kind: 'notice', title: 'The oven is hot', why: 'It was left on.', raisedBy: 'daemon', ...over };
    const meta = { requestId: `n:${String(n)}`, raiseKey, ...(standing ? { mode: 'standing' as const } : {}) };
    return (await store.view(by).raise(input as RaiseInput, meta as never)) as AskId;
  };
  return {
    store,
    notices,
    raise,
    warnings,
    held: () => held,
    writes: () => writes,
    damage: () => {
      broken = true;
    },
    show: async (id: AskId) => await store.view('agenda').show(id),
  };
}
const fromFerret = { raisedBy: 'agent', from: 'f1', about: { kind: 'ferret', ref: 'f1' } } as Partial<RaiseInput>;
const named = (id: AskId, version = 1) => ({ id, version });

const BEFORE = at('2026-12-27T16:59:59.000Z');
const ofFerret = { raisedBy: 'agent', raiser: 'f1', from: 'f1' } as const;

describe('noticeAs', () => {
  test('a notice waits for a Got it, unless it only tells or was there before notices counted', () => {
    expect(noticeAs(row({}), file())).toBe('counts');
    expect(noticeAs(row({ told: true }), file())).toBe('told');
    expect(noticeAs(row({ ...ofFerret, at: BEFORE }), file())).toBe('old');
    expect(noticeAs(row({ told: true, at: at('2026-12-27T16:59:59.000Z') }), file())).toBe('told');
  });

  test('a notice of the computer that still stands counts however old it is: a spend limit, a login that ends soon, the Warden', () => {
    for (const raiser of ['usage', 'logins', 'warden'])
      expect([raiser, noticeAs(row({ raiser, at: BEFORE }), file())]).toEqual([raiser, 'counts']);
  });

  test('a ferret’s from before is news again with new words, or when its item is finished after', () => {
    const old = { ...ofFerret, at: BEFORE };
    expect(noticeAs(row({ ...old, saidAt: '2026-12-27T16:59:59.500Z' }), file())).toBe('old');
    expect(noticeAs(row({ ...old, saidAt: '2026-12-27T17:00:00.001Z' }), file())).toBe('counts');
  });

  test('seen is for exactly the words that were drawn: new words come back', () => {
    const seen = file({ A1: { version: 1, at: SINCE } });
    expect(noticeAs(row({ told: true }), seen)).toBe('seen');
    expect(noticeAs(row({ told: true, version: 2 }), seen)).toBe('told');
    // A mark never quiets a notice that waits for a Got it.
    expect(noticeAs(row({}), seen)).toBe('counts');
  });

  test('a task, a review, a Request and what is over have no such word; with no file every notice counts', () => {
    expect(noticeAs(row({ type: 'task' }), file())).toBeUndefined();
    expect(noticeAs(row({ type: 'agenda' }), file())).toBeUndefined();
    expect(noticeAs(row({ request: 'own' }), file())).toBeUndefined();
    expect(noticeAs(row({ state: 'answered' }), file())).toBeUndefined();
    expect(noticeAs(row({ at: at('2020-01-01T00:00:00.000Z') }), undefined)).toBe('counts');
  });
});

describe('since when a notice counts', () => {
  test('is written once, at the first start, and never moved', async () => {
    const fresh = world();
    expect((await fresh.notices.begin()).since).toBe(SINCE);
    await fresh.notices.begin();
    expect(fresh.writes()).toBe(1);
    const older = world({ format: 1, since: at('2026-12-01T00:00:00.000Z'), seen: {} });
    expect((await older.notices.begin()).since).toBe(at('2026-12-01T00:00:00.000Z'));
    expect(older.writes()).toBe(0);
  });

  test('a list without a notice reads no file; a damaged file costs no list: every notice counts and the log says it', async () => {
    const w = world(file());
    w.damage();
    const task = row({ type: 'task' });
    expect(await w.notices.place([task])).toEqual([task]);
    expect(w.warnings).toEqual([]);
    expect((await w.notices.place([row({})]))[0]?.noticeAs).toBe('counts');
    expect(w.warnings).toHaveLength(1);
  });
});

describe('seen', () => {
  test('a notice its raiser keeps current stays open, seen beside it; the same words again change nothing, new words come back', async () => {
    const w = world(file());
    const id = await w.raise('warden', 'warden:outage', {}, true);
    expect(await w.notices.act({ act: 'seen', asks: [named(id)] }, 'host')).toEqual([id]);
    expect((await w.show(id))?.state).toBe('open');
    expect(w.held()?.seen[id]).toEqual({ version: 1, at: SINCE });
    const as = async () => (await w.notices.place((await w.store.view('agenda').find({})).rows))[0]?.noticeAs;
    expect(await as()).toBe('seen');
    expect(await w.raise('warden', 'warden:outage', {}, true)).toBe(id);
    expect(await as()).toBe('seen');
    expect(await w.raise('warden', 'warden:outage', { why: 'Still on, and hotter.' }, true)).toBe(id);
    expect(await as()).toBe('told');
  });

  test('when its cause ended, the same words later are a new notice, not a seen one', async () => {
    const w = world(file());
    const id = await w.raise('warden', 'warden:outage', {}, true);
    await w.notices.act({ act: 'seen', asks: [named(id)] }, 'host');
    await w.store.view('warden').close(id, { reason: 'source-gone' }, { requestId: 'over' as never });
    const again = await w.raise('warden', 'warden:outage', {}, true);
    expect(again).not.toBe(id);
    const rows = await w.notices.place((await w.store.view('agenda').find({ state: ['open'] })).rows);
    expect(rows.map(each => [each.id, each.noticeAs])).toEqual([[again, 'told']]);
  });

  test('a ferret’s own --no-ack notice is ended by it, as an answer the build before knows, and so is a word about a rule', async () => {
    const w = world(file());
    const own = await w.raise('f1', toldKey('f1', 'r1'), { ...fromFerret });
    const rule = await w.raise('asks', 'rule-notice:f1:ended:r2');
    expect(await w.notices.act({ act: 'seen', asks: [named(own), named(rule)] }, 'host')).toEqual([own, rule]);
    expect([(await w.show(own))?.state, (await w.show(rule))?.state]).toEqual(['answered', 'answered']);
    expect(w.held()?.seen).toEqual({});
  });

  test('new words in between: it stays as it is', async () => {
    const w = world(file());
    const id = await w.raise('warden', 'warden:outage', {}, true);
    await w.raise('warden', 'warden:outage', { why: 'Still on, and hotter.' }, true);
    expect(await w.notices.act({ act: 'seen', asks: [named(id, 1)] }, 'host')).toEqual([]);
    expect(w.held()?.seen).toEqual({});
  });

  test('never ends or marks what waits for a Got it, a task or an unknown id', async () => {
    const w = world(file());
    const waits = await w.raise('usage', 'budget:work:daily');
    const task = await w.raise('warden', 'warden:outage-task', { kind: 'task' });
    expect(
      await w.notices.act({ act: 'seen', asks: [named(waits), named(task), named('A999' as AskId)] }, 'host'),
    ).toEqual([]);
    expect([(await w.show(waits))?.state, (await w.show(task))?.state]).toEqual(['open', 'open']);
  });

  test('one that was over before the look is done, and nothing is written for it', async () => {
    const w = world(file());
    const id = await w.raise('warden', 'warden:outage', {}, true);
    await w.store.view('warden').close(id, { reason: 'source-gone' }, { requestId: 'over' as never });
    const before = w.writes();
    expect(await w.notices.act({ act: 'seen', asks: [named(id)] }, 'host')).toEqual([id]);
    expect([w.writes(), w.held()?.seen]).toEqual([before, {}]);
  });

  test('two devices at once: one Got it, and no error for the second', async () => {
    const w = world(file());
    const id = await w.raise('f1', toldKey('f1', 'r1'), { ...fromFerret });
    const both = await Promise.all([
      w.notices.act({ act: 'seen', asks: [named(id)] }, 'device:one'),
      w.notices.act({ act: 'seen', asks: [named(id)] }, 'device:two'),
    ]);
    expect(both).toEqual([[id], [id]]);
    expect(w.store.answers.filter(each => each.ask === id)).toHaveLength(1);
  });
});

describe('in the very moment of the answer', () => {
  /** The notice as it is read first and after the refusal, and what the answer throws. */
  const refusing = (failure: Error, after: 'open' | 'answered') => {
    const states = ['open', after];
    const ask = { ...row({ told: true, raiser: 'asks' }), raiseKey: 'rule-notice:f1:ended:r1' };
    return new Notices({
      store: { read: async () => file(), update: async () => undefined },
      asks: {
        show: async () => ({ ...ask, state: states.shift() }) as never,
        answer: async () => {
          throw failure;
        },
      },
      now: () => SINCE,
      warn: () => undefined,
    }).act({ act: 'seen', asks: [named('A1' as AskId)] }, 'host');
  };
  const refused = () => new AskRefusedError('It is over.');

  test('another device was first: done, and no error', async () => {
    expect(await refusing(refused(), 'answered')).toEqual(['A1' as AskId]);
  });

  test('its raiser gave it new words: not done, and no error', async () => {
    expect(await refusing(refused(), 'open')).toEqual([]);
  });

  test('a fault of the machine is said, never taken for done', async () => {
    await expect(refusing(new Error('the disk is full'), 'open')).rejects.toThrow('the disk is full');
  });
});

describe('the file never grows without end', () => {
  const day = (n: number) => at(new Date(Date.parse('2026-01-01T00:00:00.000Z') + n * 60_000).toISOString());
  /** Marks of notices that are long over (the store knows none of them). */
  const over = (count: number, from = 0) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, n) => [`A${String(9000 + n)}`, { version: 1, at: day(from + n) }]),
    );

  test('the mark of a notice that is over goes first, the oldest one; one that still stands stays seen though its mark is older', async () => {
    const w = world(file());
    const stands = await w.raise('warden', 'warden:outage', {}, true);
    const full = world(file({ [stands]: { version: 1, at: day(0) }, ...over(SEEN_KEPT - 1, 1) }));
    expect(await full.raise('warden', 'warden:outage', {}, true)).toBe(stands);
    const next = await full.raise('warden', 'warden:machine-reading', {}, true);
    await full.notices.act({ act: 'seen', asks: [named(next)] }, 'host');
    const kept = Object.keys(full.held()?.seen ?? {});
    expect(kept).toHaveLength(SEEN_KEPT);
    expect(kept).toEqual(expect.arrayContaining([stands, next, 'A9001']));
    expect(kept).not.toContain('A9000');
    // The same notice seen again in new words takes no more room.
    await full.raise('warden', 'warden:machine-reading', { why: 'Still on, and hotter.' }, true);
    await full.notices.act({ act: 'seen', asks: [named(next, 2)] }, 'host');
    expect(Object.keys(full.held()?.seen ?? {})).toHaveLength(SEEN_KEPT);
    expect(full.held()?.seen[next]?.version).toBe(2);
  });

  test('only when every one of them still stands the oldest goes', async () => {
    let held: NoticesFile | undefined = file(over(SEEN_KEPT));
    const notices = new Notices({
      store: {
        read: async () => held,
        update: async change => {
          held = change(held);
        },
      },
      asks: {
        show: async id => ({ ...row({ id, told: true }), raiseKey: 'warden:outage' }) as never,
        answer: async () => undefined as never,
      },
      now: () => SINCE,
      warn: () => undefined,
    });
    await notices.act({ act: 'seen', asks: [named('A1' as AskId)] }, 'host');
    expect(Object.keys(held?.seen ?? {})).toHaveLength(SEEN_KEPT);
    expect(held?.seen.A9000).toBeUndefined();
    expect(held?.seen.A1).toBeDefined();
  });

  test('as many marks as are kept, each at its longest, fit into the size its store allows', () => {
    const longest = Object.fromEntries(
      Array.from({ length: SEEN_KEPT }, (_, n) => [
        `A${String(999_999_999_999_999 - n)}`,
        { version: Number.MAX_SAFE_INTEGER, at: SINCE },
      ]),
    );
    expect(NoticesFileSchema.safeParse(file(longest)).success).toBe(true);
    // The file as a person reads it: indented, with its last newline.
    expect(`${JSON.stringify(file(longest), null, 2)}\n`.length).toBeLessThan((NOTICES.maxBytes ?? 0) / 1.5);
  });
});

describe('the one press on the old ones', () => {
  test('ends exactly the notices it names, each at the words that were drawn', async () => {
    const w = world(file());
    const first = await w.raise('usage', 'budget:work:daily');
    const second = await w.raise('usage', 'budget:work:week', {}, true);
    const third = await w.raise('usage', 'budget:play:week');
    await w.raise('usage', 'budget:work:week', { why: 'It is worse now.' }, true);
    expect(await w.notices.act({ act: 'got-it', asks: [named(first), named(second)] }, 'host')).toEqual([first]);
    expect(await Promise.all([first, second, third].map(async id => (await w.show(id))?.state))).toEqual([
      'answered',
      'open',
      'open',
    ]);
  });

  test('never answers a question or a task', async () => {
    const w = world(file());
    const question = await w.raise('usage', 'budget:ask', { kind: 'yesno' });
    expect(await w.notices.act({ act: 'got-it', asks: [named(question)] }, 'host')).toEqual([]);
    expect((await w.show(question))?.state).toBe('open');
  });
});
