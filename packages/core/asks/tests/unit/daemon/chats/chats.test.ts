/**
 * WHAT A WATCH OR A LOOP ASKS ABOUT A TASK stands in the chat of the ferret that leads the task, and gives that ferret no right. Over the real store.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { type AskId, askLineTag, ferretsOfAsk, type RaiseInput } from '../../../../contract/v2/index.ts';
import { onBoard } from '../../../../daemon/lib/routes/visibility.ts';
import { itemsToTheirFerrets } from '../../../../daemon/lib/topics/whose-item.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const WREN = 'f-wren';
const FINCH = 'f-finch';
const LEAD = 'f-lead';
let rig: AsksRig;
const now = (): Instant => '2026-12-28T20:00:00.000Z' as Instant;
beforeEach(async () => {
  rig = await asksRig({ now });
  rig.leads.set(WREN, LEAD);
});
afterEach(async () => await rig.dispose());
const meta = (by?: string) => ({ requestId: crypto.randomUUID(), ...(by === undefined ? {} : { by }) });

const raise = async (over: Partial<RaiseInput> = {}): Promise<AskId> =>
  (await rig.service().raise(
    'loops',
    {
      ...{ kind: 'reply', title: 'May the watch start?', why: 'It looks at the pond each morning.', urgency: 2 },
      ...{ about: { kind: 'task', ref: 'F1' }, raisedBy: 'daemon', ...over },
    } as RaiseInput,
    meta(),
  )) as AskId;
const look = async (lead = WREN) => {
  const told: string[] = [];
  const moved = await itemsToTheirFerrets({
    store: rig.store(),
    publish: { changed: ({ ask }) => void told.push(ask) },
    ferretsOf: async () => [lead],
    sessions: { has: async ferret => ferret.startsWith('f-') },
  });
  return { moved, told };
};
const listOf = async (ferret: string, state: 'open' | 'answered' = 'open') =>
  await rig.service().find('agenda', { in: `ferret:${ferret}`, state: [state] });
const refusal = async (work: Promise<unknown>): Promise<string | undefined> =>
  await work.then(
    () => undefined,
    (error: unknown) => (error as Error).name,
  );

test('it stands in the chat of the ferret that leads the task, and is about the task still', async () => {
  const id = await raise();
  const before = await rig.service().show(id);
  expect((await listOf(WREN)).rows).toEqual([]);
  const { version } = await listOf(WREN);
  expect(await look()).toEqual({ moved: 1, told: [id] });
  const page = await listOf(WREN);
  expect(page.version).not.toBe(version);
  expect(page.rows).toMatchObject([{ id, chat: WREN, about: { kind: 'task', ref: 'F1' } }]);
  expect(page.rows[0]).not.toHaveProperty('from');
  expect(page.rows.flatMap(ferretsOfAsk)).toEqual([WREN]);
  expect(await rig.service().show(id)).toEqual({ ...before, chat: WREN } as never);
  const row = await rig.service().row(id);
  expect([WREN, LEAD].map(ferret => row !== undefined && onBoard(row, ferret))).toEqual([true, false]);
  // What goes by the task still finds it.
  expect((await rig.service().find('agenda', { in: 'task:F1' })).rows.map(each => each.id)).toEqual([id]);
  // Nothing changed: nothing is written, and nobody is told.
  expect(await look()).toEqual({ moved: 0, told: [] });
  expect((await listOf(WREN)).version).toBe(page.version);
  await rig.restart();
  expect((await listOf(WREN)).rows).toEqual(page.rows);
});

test('it is the owner’s to answer: neither the ferret nor its lead can do anything to it', async () => {
  const id = await raise();
  await look();
  const service = rig.service();
  for (const by of [WREN, LEAD]) {
    expect(await refusal(service.answer('agenda', id, { effect: 'done', text: 'yes' }, meta(by)))).toBe(
      'AskForbiddenError',
    );
    expect(await refusal(service.close('agenda', id, { reason: 'dismissed' }, meta(by)))).toBe('AskForbiddenError');
    const until = '2026-12-29T20:00:00.000Z' as Instant;
    expect(await refusal(service.snooze('agenda', id, { until }, meta(by)))).toBe('AskForbiddenError');
    expect(await refusal(service.ownerAction('agenda', { action: 'snooze', ask: id, until }, meta(by)))).toBe(
      'AskForbiddenError',
    );
  }
  expect((await service.row(id))?.state).toBe('open');
});

test('the owner puts it off and brings it back by the machine’s road too, and answers it there never', async () => {
  const id = await raise();
  const service = rig.service();
  await service.ownerAction(
    'agenda',
    { action: 'snooze', ask: id, until: '2026-12-29T20:00:00.000Z' as Instant },
    meta('host'),
  );
  expect((await service.row(id))?.snoozed_until).not.toBeNull();
  await service.ownerAction('agenda', { action: 'unsnooze', ask: id }, meta('host'));
  expect((await service.row(id))?.snoozed_until).toBeNull();
  expect(await refusal(service.ownerAction('agenda', { action: 'dismiss', ask: id }, meta('host')))).toBe(
    'AskForbiddenError',
  );
});

test('it goes along when the task changes hands, and out of the chat it was in', async () => {
  const id = await raise();
  const other = await raise({ about: { kind: 'task', ref: 'F2' } });
  await look();
  expect(await look(FINCH)).toEqual({ moved: 2, told: [other, id] });
  expect((await listOf(WREN)).rows).toEqual([]);
  expect((await listOf(FINCH)).rows.map(row => [row.id, row.chat])).toEqual([
    [other, FINCH],
    [id, FINCH],
  ]);
  expect((await look(WREN)).moved).toBe(2);
  expect((await listOf(FINCH)).rows).toEqual([]);
});

test('its answer stays in that chat, and an ask that is over goes nowhere any more', async () => {
  const id = await raise();
  await look();
  await rig.service().answer('agenda', id, { effect: 'done', text: 'yes' }, meta('host'));
  expect((await listOf(WREN, 'answered')).rows.map(row => [row.id, row.chat])).toEqual([[id, WREN]]);
  expect(await look(FINCH)).toEqual({ moved: 0, told: [] });
  // Answered between the look and the write: nothing is written.
  const late = await raise();
  const store = rig.store();
  const moved = await itemsToTheirFerrets({
    store: {
      rows: async plan => {
        const rows = await store.rows(plan);
        if (rows.length > 0) await rig.service().answer('agenda', late, { effect: 'done', text: 'no' }, meta('host'));
        return rows as never;
      },
      commit: async mutation => await store.commit(mutation),
    },
    publish: { changed: () => undefined },
    ferretsOf: async () => [WREN],
    sessions: { has: async () => true },
  });
  expect(moved).toBe(0);
  expect((await rig.service().row(late))?.chat).toBeNull();
});

test('what only tells, what a ferret raised, and a task nobody known leads are in no chat by this', async () => {
  const notice = await raise({ kind: 'notice', title: 'The watch runs since this morning.', urgency: 0 });
  const own = await rig.service().raise(
    WREN,
    {
      ...{ kind: 'reply', title: 'Which colour?', why: 'Blue or red.', urgency: 1 },
      ...{ about: { kind: 'task', ref: 'F1' }, from: WREN, raisedBy: 'agent' },
    } as RaiseInput,
    meta(),
  );
  await raise({ about: { kind: 'machine' } });
  expect((await look()).moved).toBe(0);
  for (const each of [notice, own]) expect(await rig.service().show(each)).not.toHaveProperty('chat');
  await raise();
  expect((await look('host')).moved).toBe(0);
});

test('its line on a phone names no ferret, whichever chat it stands in; the one of a ferret’s own ask does', () => {
  const ask = { id: 'A7', type: 'reply', raisedBy: 'daemon', about: { kind: 'task', ref: 'F1' } } as never;
  expect([askLineTag(ask, WREN), askLineTag(ask, '')]).toEqual(['agenda-:A7', 'agenda-:A7']);
  const own = { id: 'A7', type: 'reply', raisedBy: 'agent', from: WREN, about: { kind: 'task', ref: 'F1' } } as never;
  expect(askLineTag(own, WREN)).toBe('agenda-f-wren:A7');
});
