/**
 * WHOSE ITEM IT IS WHEN THE PROGRAM ASKS: the yes to a ferret's plan is raised by the Board and is about that ferret, so its list, its chat and its own
 * commands have it, and it stays the owner's alone to answer. Over the real store.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { AskId, OwnerAction } from '../../../../contract/v2/index.ts';
import { ferretsOfAsk, isProgramsItem } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { itemsToTheirFerrets, type WhoseItemDeps, toItsChat } from '../../../../daemon/lib/topics/whose-item.ts';
import { onBoard } from '../../../../daemon/lib/routes/visibility.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const WREN = 'f-wren';
const LEAD = 'f-lead';
let rig: AsksRig;
let topics: TopicsService;
let clock = 0;
const now = (): Instant => new Date(clock).toISOString() as Instant;
beforeEach(async () => {
  clock = Date.parse('2026-12-28T20:00:00.000Z');
  rig = await asksRig({ now });
  rig.leads.set(WREN, LEAD);
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: () => 'unavailable',
  });
});
afterEach(async () => await rig.dispose());
const meta = (by?: string) => ({ requestId: crypto.randomUUID(), ...(by === undefined ? {} : { by }) });

/** The yes to a plan as the Board asks for it; with no ferret it is stored as an older build stored every one. */
const ask = async (ferret: string | undefined, tasks: readonly string[] = ['F1'], key = `board.spec:${tasks[0]}:v1`) =>
  await topics.raiseAgenda(
    'board',
    {
      agenda: {
        title: 'Approve the spec: Pond Watch',
        premise: 'The pond is looked at each morning.',
        context: '',
        whereWeAre: 'Nothing is built yet.',
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                { id: 'approve', label: 'Approve' },
                { id: 'change', label: 'Change it' },
              ],
              recommended: 'approve',
              why: 'Approve only if it is what you want.',
            },
            after: 'Work starts.',
          },
        ],
        links: { tasks: [...tasks], artifacts: [] },
      },
      urgency: 1,
    },
    { requestId: crypto.randomUUID(), raiseKey: key },
    ferret,
  );
const listOf = async (ferret: string): Promise<readonly AskId[]> =>
  (await rig.service().find('agenda', { in: `ferret:${ferret}`, state: ['open'] })).rows.map(row => row.id);
const refusal = async (work: Promise<unknown>): Promise<string | undefined> =>
  await work.then(
    () => undefined,
    (error: unknown) => (error as Error).name,
  );
const answer = async (id: AskId, by: string, reply: object = { type: 'choice', choice: 'approve' }) =>
  await topics.answerAgenda(
    'asks',
    id,
    { etag: (await topics.readAgenda(id, { existing: false }))?.etag, reply } as never,
    meta(by),
  );
const LATER = { type: 'later', until: '2026-12-29T20:00:00.000Z' };

test('the Board’s question about a ferret’s plan is in that ferret’s list, on its board, and once', async () => {
  const id = await ask(WREN);
  expect(await listOf(WREN)).toEqual([id]);
  expect(await listOf(LEAD)).toEqual([]);
  const row = await rig.service().row(id);
  // What the ferret's own reading command goes by.
  expect(row !== undefined && onBoard(row, WREN)).toBe(true);
  expect(row).toMatchObject({ about_kind: 'ferret', about_ref: WREN, from_ferret: null, raised_by: 'daemon' });
  const [shown] = (await rig.service().find('agenda', { in: 'me' })).rows;
  expect(shown === undefined ? [] : ferretsOfAsk(shown)).toEqual([WREN]);
  expect(shown !== undefined && isProgramsItem(shown)).toBe(true);
});

test('it is the owner’s alone: neither the ferret nor its lead can answer it, put it off or put it away', async () => {
  const id = await ask(WREN);
  for (const by of [WREN, LEAD]) {
    expect(await refusal(answer(id, by))).toBe('AskForbiddenError');
    expect(await refusal(answer(id, by, LATER))).toBe('AskForbiddenError');
    expect(await refusal(rig.service().close('asks', id, { reason: 'dismissed' }, meta(by)))).toBe('AskForbiddenError');
  }
  expect((await rig.service().row(id))?.state).toBe('open');
  await answer(id, 'host');
  expect(await rig.service().row(id)).toMatchObject({ state: 'answered', answered_by: 'host' });
});

test('Later and its Undo: the owner’s own road takes an item whoever it is about, and nobody else’s', async () => {
  const id = await ask(WREN);
  const act = async (action: OwnerAction, by = 'host') => await rig.service().ownerAction('agenda', action, meta(by));
  await answer(id, 'host', LATER);
  expect((await rig.service().row(id))?.snoozed_until).not.toBeNull();
  expect(await refusal(act({ action: 'unsnooze', ask: id }, WREN))).toBe('AskForbiddenError');
  await act({ action: 'unsnooze', ask: id });
  expect(await rig.service().row(id)).toMatchObject({ state: 'open', snoozed_until: null, waiting: 'owner' });
});

const step = async (over: Partial<WhoseItemDeps> & { readonly leads?: Readonly<Record<string, string>> } = {}) => {
  const told: string[] = [];
  const moved = await itemsToTheirFerrets({
    store: rig.store(),
    publish: { changed: ({ ask: id }) => void told.push(id) },
    ferretsOf: async task => [over.leads?.[task] ?? WREN, 'f-helper'],
    sessions: { has: async ferret => ferret.startsWith('f-') },
    ...over,
  });
  return { moved, told };
};

test('an item an older build raised gets its ferret once: the same item, the same version, and nothing the second time', async () => {
  const id = await ask(undefined);
  const before = await rig.service().row(id);
  expect(before).toMatchObject({ about_kind: 'machine', about_ref: null });
  const version = async () => (await rig.service().find('agenda', { in: `ferret:${WREN}`, limit: 1 })).version;
  const first = await version();
  expect(await step()).toEqual({ moved: 1, told: [id] });
  // An open page reads by this: it hears of the item now, and of nothing when nothing changed.
  const second = await version();
  expect(second).not.toBe(first);
  expect(await rig.service().row(id)).toEqual({ ...before, about_kind: 'ferret', about_ref: WREN } as never);
  expect(await listOf(WREN)).toEqual([id]);
  for (let look = 0; look < 3; look += 1) expect(await step()).toEqual({ moved: 0, told: [] });
  expect(await version()).toBe(second);
  await rig.restart();
  expect(await listOf(WREN)).toEqual([id]);
});

test('a question about a task stands in the chat of its ferret at the raise, and stays about its task', async () => {
  const raised = async (n: number) =>
    await rig.service().raise(
      'loops',
      {
        kind: 'reply',
        title: 'Approve a watch',
        why: 'It is for a task.',
        about: { kind: 'task', ref: `F${String(n)}` },
        raisedBy: 'daemon',
      } as never,
      { requestId: crypto.randomUUID(), raiseKey: `loops.watch:F${String(n)}:ab12` },
    );
  const told: string[] = [];
  const deps: WhoseItemDeps = {
    store: rig.store(),
    publish: { changed: ({ ask: id }) => void told.push(id) },
    ferretsOf: async task => (task === 'F1' ? [WREN] : []),
    sessions: { has: async ferret => ferret === WREN },
  };
  const id = await raised(1);
  await toItsChat(deps, id);
  // The same question raised again writes nothing.
  await toItsChat(deps, id);
  const [shown] = (await rig.service().find('agenda', { in: 'me' })).rows;
  expect(shown).toMatchObject({ id, chat: WREN, about: { kind: 'task', ref: 'F1' }, request: 'own' });
  expect(told).toEqual([id]);
  // Nobody leads it yet: nothing is written, and the next look finds it.
  const nobodys = await raised(2);
  await toItsChat(deps, nobodys);
  expect(told).toEqual([id]);
  expect((await step({ leads: { F1: WREN, F2: LEAD } })).told).toEqual([nobodys]);
});

test('a look at a hundred items that stand right writes nothing; one with no ferret comes before them all', async () => {
  const old = await ask(undefined, ['F900']);
  for (let n = 1; n <= 100; n += 1) await ask(WREN, [`F${String(n)}`]);
  let writes = 0;
  const store = rig.store();
  const counted = {
    rows: async (plan: never) => await store.rows(plan),
    commit: async (mutation: never) => {
      writes += 1;
      return await store.commit(mutation);
    },
  } as unknown as WhoseItemDeps['store'];
  expect((await step({ store: counted })).told).toEqual([old]);
  expect(writes).toBe(1);
  expect((await step({ store: counted })).moved).toBe(0);
  expect(writes).toBe(1);
});

test('one ask read by itself says what a list says of it: that it only wants a Got it', async () => {
  const id = await topics.raiseAgenda(
    'board',
    {
      agenda: {
        title: 'Built: Pond Watch',
        premise: 'The pond is looked at each morning.',
        context: '',
        whereWeAre: 'It is built.',
        rounds: [{ action: { type: 'got-it' }, after: 'Nothing changes.' }],
        links: { tasks: ['F1'], artifacts: [] },
      },
      urgency: 1,
    },
    { requestId: crypto.randomUUID(), raiseKey: 'board.built:F1:v1' },
    WREN,
  );
  const [listed] = (await rig.service().find('agenda', { in: `ferret:${WREN}` })).rows;
  expect([listed?.gotIt, (await rig.service().show(id))?.gotIt]).toEqual(['first', 'first']);
  expect((await rig.service().show(await ask(WREN)))?.gotIt).toBeUndefined();
});

test('it goes on with its task when that changes hands', async () => {
  const id = await ask(WREN);
  expect((await step({ leads: { F1: 'f-finch' } })).moved).toBe(1);
  expect([await listOf(WREN), await listOf('f-finch')]).toEqual([[], [id]]);
});

test('what has no ferret stays as it is: no task, two tasks, a lead nobody knows, a board that cannot say, one that is over', async () => {
  const none = await ask(undefined, [], 'board.day-limit:2026-12-28:n1');
  const two = await ask(undefined, ['F1', 'F2'], 'board.two:1');
  const over = await ask(undefined, ['F3']);
  await answer(over, 'host');
  expect((await step()).moved).toBe(0);
  const id = await ask(undefined, ['F4']);
  expect((await step({ leads: { F4: 'host' } })).moved).toBe(0);
  expect((await step({ ferretsOf: async () => [] })).moved).toBe(0);
  expect((await step({ ferretsOf: () => Promise.reject(new Error('off')) })).moved).toBe(0);
  expect((await step({ sessions: { has: () => Promise.reject(new Error('off')) } })).moved).toBe(0);
  for (const each of [none, two, over, id]) expect((await rig.service().row(each))?.about_kind).toBe('machine');
  // Answered between the look and the write: it is left alone, and nobody is told.
  const store = rig.store();
  const late = {
    rows: async (plan: never) => {
      const rows = await store.rows(plan);
      if (rows.length > 0) await answer(id, 'host');
      return rows;
    },
    commit: async (mutation: never) => await store.commit(mutation),
  } as unknown as WhoseItemDeps['store'];
  expect(await step({ store: late })).toEqual({ moved: 0, told: [] });
});
