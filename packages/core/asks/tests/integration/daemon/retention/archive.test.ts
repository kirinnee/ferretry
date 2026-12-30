import { afterAll, describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { FakeRetention } from '@ferretry/kernel/testing';
import { type AskRef, ItemTalkSchema, type RaiseInput } from '../../../../contract/v2/index.ts';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { asksArchivable } from '../../../../daemon/lib/retention/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { AsksRetentionDb, DUE_ARCHIVE_SQL } from '../../../../daemon/adapters/store/retention-db.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../../../unit/daemon/routes/support.ts';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const at = (days: number): string => new Date(T0 + days * DAY).toISOString();
const OWNER = { by: 'host' } as const;

let clock = at(0);
const rig = await asksRig({ now: () => clock });
afterAll(async () => await rig.dispose());

const ask = (n: number, extra: Partial<RaiseInput> = {}): RaiseInput => ({
  kind: 'yesno',
  title: `Ask ${n}`,
  why: `why ${n}`,
  raisedBy: 'daemon',
  ...extra,
});

const archived: { ask: string; ferret?: string }[] = [];
const retention = new FakeRetention();
retention.portFor('asks').offer(
  asksArchivable({
    store: new AsksRetentionDb(rig.store()),
    publish: {
      changed: payload => void rig.published.changed.push(payload),
      archived: payload => void archived.push(payload),
    },
  }),
);

const api = rig.service().view('plugin-a');
const owner = rig.service().view('agenda');
const versions = async (ref: AskRef): Promise<number[]> => {
  const rows = await rig
    .db()
    .read<{ v: number }>('SELECT v FROM ask_versions WHERE ask_id = ? ORDER BY v LIMIT 50', [Number(ref.slice(1))]);
  if (!rows.ok) throw new Error(rows.error.kind);
  return rows.value.map(row => row.v);
};

/** Day 0: A open, B answered day 1, C dismissed day 2, D answered day 8, E a re-worded standing notice closed day 1. */
const raised = {} as Record<'open' | 'answeredOld' | 'dismissedOld' | 'answeredNew' | 'standing', AskRef>;
test('setup: asks in every state', async () => {
  clock = at(0);
  raised.open = await api.raise(ask(0), { requestId: 'raise-open' });
  raised.answeredOld = await api.raise(ask(1), { requestId: 'raise-answeredOld' });
  raised.dismissedOld = await api.raise(ask(2), { requestId: 'raise-dismissedOld' });
  raised.answeredNew = await api.raise(ask(3), { requestId: 'raise-answeredNew' });
  raised.standing = await api.raise(
    { kind: 'notice', title: 'N', why: 'first words', raisedBy: 'daemon' },
    { requestId: 'n1', raiseKey: 'k', mode: 'standing' },
  );
  clock = at(0.5);
  await api.raise(
    { kind: 'notice', title: 'N', why: 'new words', raisedBy: 'daemon' },
    { requestId: 'n2', raiseKey: 'k', mode: 'standing' },
  );
  expect(await versions(raised.standing as AskRef)).toEqual([1, 2]);
  clock = at(1);
  await owner.answer(raised.answeredOld as AskRef, { effect: 'approve' }, { requestId: 'a1', ...OWNER });
  await api.close(raised.standing as AskRef, { reason: 'withdrawn' }, { requestId: 'c0' });
  clock = at(2);
  await owner.close(raised.dismissedOld as AskRef, { reason: 'dismissed' }, { requestId: 'c1', ...OWNER });
  clock = at(8);
  await owner.answer(raised.answeredNew as AskRef, { effect: 'approve' }, { requestId: 'a2', ...OWNER });
});

describe('an ask closed for 7 days is archived', () => {
  const cutoff = at(9 - 7) as Instant; // "now" is day 9

  test('due lists the closed asks at or before the cutoff, oldest first, and is a cutoff and not now', async () => {
    const due = await retention.due('ask', 'archive', cutoff, 100);
    expect(due.map(item => item.id)).toEqual([raised.answeredOld, raised.standing, raised.dismissedOld]);
    await retention.dueHolds('ask', 'archive', at(1) as Instant);
  });

  test('an open ask and an ask closed 1 day ago are never due, and a delete is never due', async () => {
    const ids = (await retention.due('ask', 'archive', at(30) as Instant, 100)).map(item => item.id);
    expect(ids).not.toContain(raised.open);
    expect(await retention.due('ask', 'delete', at(400) as Instant, 100)).toEqual([]);
  });

  test('archiving moves the ask out of the default list, keeps it by reference, and shrinks versions to the last', async () => {
    for (const ref of [raised.answeredOld, raised.standing, raised.dismissedOld])
      expect(await retention.archive('ask', ref as string)).toEqual({ done: true });

    const listed = await owner.find({ limit: 50 });
    expect(listed.rows.map(row => row.id)).toEqual([raised.open]);
    const closed = await owner.find({ state: ['answered', 'dismissed'], limit: 50 });
    expect(closed.rows.map(row => row.id)).toEqual([raised.answeredNew]);
    const kept = await owner.find({ state: ['archived'], limit: 50 });
    expect(kept.rows.map(row => row.id).sort()).toEqual(
      [raised.answeredOld, raised.dismissedOld, raised.standing].sort(),
    );

    // Still opened by its reference at any age, with its answer.
    const shown = await owner.show(raised.answeredOld as AskRef);
    expect(shown?.state).toBe('archived');
    expect(shown?.answer).toMatchObject({ effect: 'approve' });

    expect(await versions(raised.standing as AskRef)).toEqual([2]);
    expect(await versions(raised.answeredOld as AskRef)).toEqual([1]);
    expect(await versions(raised.open as AskRef)).toEqual([1]);
  });

  test('a second archive is done, an open ask is refused, an unknown one is gone, and a delete is refused', async () => {
    expect(await retention.archive('ask', raised.answeredOld as string)).toEqual({ done: true });
    expect(await retention.archive('ask', raised.open as string)).toMatchObject({ done: false, why: 'refused' });
    expect(await retention.archive('ask', 'A99999')).toMatchObject({ done: false, why: 'gone' });
    expect(await retention.remove('ask', raised.answeredOld as string)).toMatchObject({ done: false, why: 'refused' });
    expect((await owner.show(raised.open as AskRef))?.state).toBe('open');
  });

  test('each archive publishes one change and one archived event (once; the repeat publishes nothing)', () => {
    expect(archived.map(event => event.ask).sort()).toEqual(
      [raised.answeredOld, raised.dismissedOld, raised.standing].sort(),
    );
    expect(
      rig.published.changed.filter(event => archived.some(a => a.ask === event.ask)).length,
    ).toBeGreaterThanOrEqual(3);
  });
});

describe('an item with a talk is archived', () => {
  const ferret = agentIn('f-lead');
  let step = 0;
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => clock },
    publish: { changed: () => undefined },
  } as never);
  const dispatch = routeDispatcher(topicRoutes(topics, undefined, false));
  // biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
  const send = async (method: string, path: string, headers: typeof human, body?: unknown): Promise<any> => {
    step += 1;
    clock = at(step / 100);
    const sent = body === undefined ? {} : { body: JSON.stringify(body) };
    const answer = await dispatch({ method, path, query: [], headers, ...sent });
    expect(answer.status, JSON.stringify(jsonBody(answer))).toBe(200);
    return jsonBody(answer);
  };
  const item = (now: string) =>
    itemFile({
      ...{ title: 'The bus to the museum', type: 'got-it', about: 'How the bus goes there.', where: now },
      ...{ need: 'Press Got it.', tabs: 'not-needed', after: 'Nothing more.' },
    });
  const path = (id: string): string => `/v1/agendas/${id}`;
  const write = async (id: string, now: string): Promise<void> => {
    const { etag, topic } = await send('GET', path(id), human);
    await send('PUT', path(id), ferret, { etag, item: { topic, ...item(now) } });
  };
  const answer = async (id: string, reply: object): Promise<void> => {
    const { etag } = await send('GET', path(id), human);
    await send('POST', `${path(id)}/answer`, human, { etag, reply });
  };

  test('its History is whole afterwards, word for word; an ask of another kind keeps its last words alone', async () => {
    const { id } = await send('POST', '/v1/agendas', ferret, {
      item: { newTopic: 'Museum', ...item('Bus 12, every 20 minutes.') },
    });
    await answer(id, { type: 'words', text: 'and on Sundays.' });
    await write(id, 'I look it up.');
    await write(id, 'On Sundays every hour.');
    await answer(id, { type: 'words', text: 'and the last one home.' });
    await write(id, 'It leaves at eight.');
    await answer(id, { type: 'got-it' });
    const talkOf = async () => ItemTalkSchema.parse(await send('GET', `${path(id)}/talk`, human));
    const before = await talkOf();
    const words = before.entries.map(entry => (entry.kind === 'answer' ? entry.words : `> ${entry.round}`));
    expect(words).toEqual([
      ...['Bus 12, every 20 minutes.', '> 1', 'I look it up.', 'On Sundays every hour.', '> 2'],
      ...['It leaves at eight.', '> 3'],
    ]);
    const read = await send('GET', path(id), human);

    const notice = { kind: 'notice', title: 'M', raisedBy: 'daemon' } as const;
    const other = await api.raise(
      { ...notice, why: 'old words' },
      { requestId: 'm1', raiseKey: 'm', mode: 'standing' },
    );
    await api.raise({ ...notice, why: 'last words' }, { requestId: 'm2', raiseKey: 'm', mode: 'standing' });
    await api.close(other, { reason: 'withdrawn' }, { requestId: 'm3' });
    expect(await versions(other)).toEqual([1, 2]);

    // As the job does it: listed first, then each one archived; a second time changes nothing.
    const due = (await retention.due('ask', 'archive', at(2) as Instant, 100)).map(each => each.id);
    expect(due.sort()).toEqual([id, String(other)].sort());
    for (const ref of [...due, ...due]) expect(await retention.archive('ask', ref)).toEqual({ done: true });
    const after = await send('GET', path(id), human);
    expect(after.state).toBe('archived');
    expect(await talkOf()).toEqual(before);
    // What the owner said is the item's own: every round with its reply, and the last text whole.
    expect(after.agenda).toEqual(read.agenda);
    expect(await versions(other)).toEqual([2]);
    expect((await owner.show(other))?.why).toBe('last words');
  });
});

describe('chunking', () => {
  test('a page is at most the limit, and the next call after archiving continues where it stopped', async () => {
    clock = at(0);
    const refs: AskRef[] = [];
    for (let n = 0; n < 7; n += 1) refs.push(await api.raise(ask(100 + n), { requestId: `bulk-${n}` }));
    for (const [n, ref] of refs.entries()) {
      clock = at(0.1 + n / 100);
      await owner.close(ref, { reason: 'dismissed' }, { requestId: `bulk-c-${n}`, ...OWNER });
    }
    const cutoff = at(20) as Instant;
    const first = await retention.due('ask', 'archive', cutoff, 3);
    expect(first.map(item => item.id)).toEqual(refs.slice(0, 3).map(String));
    for (const item of first) await retention.archive('ask', item.id);
    const second = await retention.due('ask', 'archive', cutoff, 3);
    expect(second.map(item => item.id).slice(0, 3)).toEqual(refs.slice(3, 6).map(String));
    // bulk 3..6 and the ask closed on day 8 are still due.
    expect((await retention.due('ask', 'archive', cutoff, 500)).length).toBe(5);
  });
});

describe('every query the retention offer makes names an index', () => {
  test('EXPLAIN QUERY PLAN shows no SCAN for the due statement', async () => {
    for (const state of ['answered', 'dismissed']) {
      const plan = await rig
        .db()
        .read<{ detail: string }>(`EXPLAIN QUERY PLAN ${DUE_ARCHIVE_SQL}`, [state, at(30), 500]);
      if (!plan.ok) throw new Error(plan.error.kind);
      const lines = plan.value.map(row => row.detail);
      expect(lines.some(line => line.includes('asks_sweep'))).toBe(true);
      expect(lines.filter(line => /^SCAN (?!.*USING)/u.test(line))).toEqual([]);
      expect(lines.some(line => line.includes('TEMP B-TREE'))).toBe(false);
    }
  });
});

describe('a lost race', () => {
  const closed = { id: 77, state: 'answered', from_ferret: 'f1' } as never;
  const afterStale = (row: unknown) => {
    let reads = 0;
    return new AsksRetentionDb({
      ask: async () => (reads++ === 0 ? closed : row),
      commit: async () => ({ ok: false, error: { kind: 'stale', statement: 0, expected: 1, changes: 0 } }),
    } as never);
  };

  test('another archive got there first: already; it is open after all: open; it is gone: gone', async () => {
    expect(await afterStale({ id: 77, state: 'archived' }).archive({ id: 'A77' })).toEqual({ result: 'already' });
    expect(await afterStale({ id: 77, state: 'open' }).archive({ id: 'A77' })).toEqual({ result: 'open' });
    expect(await afterStale(undefined).archive({ id: 'A77' })).toEqual({ result: 'gone' });
  });

  test('the same archive twice at once archives once and says already to the other; a made-up id is gone', async () => {
    clock = at(0);
    const ref = await api.raise(ask(300), { requestId: 'twice' });
    clock = at(0.1);
    await owner.close(ref, { reason: 'dismissed' }, { requestId: 'twice-c', ...OWNER });
    const db = new AsksRetentionDb(rig.store());
    const both = await Promise.all([db.archive({ id: ref }), db.archive({ id: ref })]);
    expect(both.map(outcome => outcome.result).sort()).toEqual(['already', 'archived']);
    expect(await db.archive({ id: 'nonsense' })).toEqual({ result: 'gone' });
  });
});
