/**
 * NO ITEM IS LOST: over all states together, an item the owner replied to is with a ferret that RUNS and has the reply, or the store says a state by which
 * it stands in one of the Inbox's lists: answered with no `reply` (Done), open with the reply `stopped` (Done), open and the owner's (Needs you), put off
 * (Later). The other half, which list each of these states has, is the page's own rule (`plugins/agenda/tests/unit/app/places.test.ts`).
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import {
  AskFerretGoneError,
  AskFerretStoppedError,
  type AskId,
  type AskReceipt,
  type AskRow,
  type RaiseInput,
} from '../../../../contract/v2/index.ts';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { FOR_GOOD } from '../../../../daemon/lib/stopped.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { itemsToTheirFerrets } from '../../../../daemon/lib/topics/whose-item.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const PHONE = 'device:phone';
const MINUTE = 60_000;
const DAY = 86_400_000;
let rig: AsksRig;
let topics: TopicsService;
let clock = 0;
const now = (): Instant => new Date(clock).toISOString() as Instant;
const later = (ms = MINUTE): void => {
  clock += ms;
};
const meta = (by?: string) => ({ requestId: crypto.randomUUID(), ...(by === undefined ? {} : { by }) });
beforeEach(async () => {
  clock = Date.parse('2026-12-28T20:00:00.000Z');
  rig = await asksRig({ now, nowMs: () => clock });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: () => 'unavailable',
  });
});
afterEach(async () => await rig.dispose());

const KINDS = ['its own item', 'a question about it', 'a question in its chat'] as const;
const REPLIES = ['a press', 'words', 'words twice'] as const;
/** When the ferret was stopped; a second set of words comes after that stop. */
const STOPS = ['never', 'before the reply', 'before it arrives', 'after it arrived'] as const;
const WAYS = ['it arrives', 'the start is refused', 'the start fails', 'the ferret is gone', 'it is not confirmed'] as const;
const ENDS = ['as it is', 'it runs', 'it runs and is stopped again', 'stopped', 'deleted'] as const;
interface Case {
  readonly kind: (typeof KINDS)[number];
  readonly reply: (typeof REPLIES)[number];
  readonly stop: (typeof STOPS)[number];
  readonly way: (typeof WAYS)[number];
  readonly end: (typeof ENDS)[number];
}
const possible = ({ kind, reply, stop, way }: Case): boolean =>
  // Only a stopped ferret is started, and only what arrived can be followed by a stop.
  (stop !== 'never' || (way !== 'the start is refused' && way !== 'the start fails')) &&
  (stop !== 'after it arrived' || way === 'it arrives') &&
  // A press on a question of the program's is the program's to read: no ferret waits for it.
  (kind === 'its own item' || reply !== 'a press');
const CASES: readonly Case[] = KINDS.flatMap(kind =>
  REPLIES.flatMap(reply =>
    STOPS.flatMap(stop => WAYS.flatMap(way => ENDS.map(end => ({ kind, reply, stop, way, end })))),
  ),
).filter(possible);

interface Standing extends Case {
  readonly name: string;
  readonly ferret: string;
  readonly id: AskId;
  runs: boolean;
  arrived: boolean;
}

const makeOne = async (kind: Case['kind'], ferret: string): Promise<AskId> => {
  if (kind === 'its own item')
    return (
      await topics.createItem(
        'asks',
        {
          item: itemFile({
            title: 'Which colour for the garden gate?',
            type: 'choice',
            overview: [{ label: 'You wanted', text: 'A new coat of paint on the garden gate' }],
            where: 'Both tins are here.',
            need: 'Pick a colour for the garden gate, so that I can start.',
            tabs: 'not-needed',
            options: [{ label: 'Green' }, { label: 'White' }],
            recommended: 'Green',
            why: 'It is the old colour.',
            after: 'I paint it.',
          } as never),
        } as never,
        meta(ferret),
        { topicsOff: true },
      )
    ).id;
  const about = kind === 'a question about it' ? { kind: 'ferret', ref: ferret } : { kind: 'task', ref: ferret };
  return (await rig.service().raise(
    'board',
    { kind: 'reply', title: 'May it go on?', why: 'It is ready.', urgency: 2, raisedBy: 'daemon', about } as RaiseInput,
    meta(),
  )) as AskId;
};
/** An item about a task goes to the chat of the ferret that leads the task: here a task has the name of its ferret. */
const toTheirChats = async (leadOf: (task: string) => string = task => task): Promise<number> =>
  await itemsToTheirFerrets({
    store: rig.store(),
    publish: { changed: () => undefined },
    ferretsOf: async task => [leadOf(task)],
    sessions: { has: async () => true },
  });
const replyOn = async (id: AskId, words: string | undefined): Promise<void> => {
  const etag = (await topics.readAgenda(id, { existing: true }))?.etag as string;
  if (words === undefined)
    await topics.answerAgenda('asks', id, { etag, reply: { type: 'choice', choice: 'white' } } as never, meta(PHONE));
  else await topics.addWords('asks', id, words, { requestId: crypto.randomUUID(), by: PHONE }, etag);
};
const allRows = async (): Promise<ReadonlyMap<string, AskRow>> => {
  const rows = new Map<string, AskRow>();
  let cursor: string | undefined;
  do {
    const page = await rig.service().find('agenda', {
      state: ['open', 'answered'],
      limit: 200,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const row of page.rows) rows.set(row.id, row);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return rows;
};
const stands = async (each: Standing, at: string | undefined): Promise<void> => {
  each.runs = at === undefined;
  await rig.service().ferretStands(each.ferret, async () => at);
};

/** What the delivery of one ferret does now. */
type Does = 'takes' | 'refuses' | 'keeps' | 'is gone' | 'never confirms';
const RECEIPTS: Partial<Record<Does, AskReceipt>> = {
  keeps: { state: 'pending' } as AskReceipt,
  'never confirms': { state: 'failed', reason: 'timed_out' } as AskReceipt,
};
const delivery = () => {
  const does = new Map<string, Does>();
  const service = rig.service();
  const drainer = new OutboxDrainer({
    store: rig.store(),
    nowMs: () => clock,
    warn: () => undefined,
    waits: async ({ effectId, ferret }) => await service.answerWaits(effectId, ferret),
    arrived: async ({ effectId, ferret }) => await service.answerArrived(effectId, ferret),
    began: async ({ effectId }) => await service.replyBegan(effectId),
    gone: async ({ effectId, ferret }) => await service.answerNeverArrived(effectId, ferret),
    lost: async ({ effectId, ferret }) => await service.answerNotConfirmed(effectId, ferret),
    delivery: () => ({
      send: async ferret => {
        if (does.get(ferret) === 'is gone') throw new AskFerretGoneError('session not found');
        if (does.get(ferret) === 'refuses') throw new AskFerretStoppedError('no login has room');
      },
      receipt: async ferret => RECEIPTS[does.get(ferret) ?? 'takes'] ?? { state: 'delivered' },
    }),
  });
  /** Looks until what is given up is given up. */
  const look = async (): Promise<void> => {
    for (let n = 0; n < 5; n += 1) {
      later(10 * MINUTE);
      while ((await drainer.drain()) > 0);
    }
  };
  return { does, look };
};

/** Every item is with a running ferret that has the reply, or says by what it stands in a list. */
const noneIsLost = async (all: readonly Standing[], when: string): Promise<void> => {
  const rows = await allRows();
  const wrong = all.flatMap(each => {
    const row = rows.get(each.id);
    const withIt = row?.reply?.state === 'working' || row?.reply?.state === 'awaiting';
    const shown =
      row !== undefined &&
      (row.state === 'open' ? row.reply?.state === 'stopped' || row.waiting === 'owner' : row.reply === undefined);
    const right = each.runs && each.arrived ? row?.reply?.state === 'working' : shown && !withIt;
    return right ? [] : [`${when}: ${each.name}: ${String(row?.state)}, ${String(row?.waiting)}, ${String(row?.reply?.state)}`];
  });
  expect(wrong).toEqual([]);
};

test(`${String(CASES.length)} ways an item can go after a reply: in none of them it is in no list`, async () => {
  const { does, look } = delivery();
  const all: Standing[] = [];
  for (const [n, each] of CASES.entries()) {
    const ferret = `f-${String(n)}`;
    const name = [each.kind, each.reply, each.stop, each.way, each.end].join(' / ');
    all.push({ ...each, name, ferret, id: await makeOne(each.kind, ferret), runs: true, arrived: false });
  }
  // A hundred at one look.
  while ((await toTheirChats()) > 0);
  const where = (test: (each: Standing) => boolean) => all.filter(test);

  later();
  for (const each of where(({ stop }) => stop === 'before the reply')) await stands(each, now());
  later();
  for (const each of all) await replyOn(each.id, each.reply === 'a press' ? undefined : 'Is it washable?');
  later();
  for (const each of where(({ stop }) => stop === 'before it arrives')) await stands(each, now());
  later();
  for (const each of where(({ reply }) => reply === 'words twice')) await replyOn(each.id, 'And how long does it last?');
  later();

  for (const each of all) {
    if (each.way === 'it arrives') {
      if (!each.runs) await stands(each, undefined);
      each.arrived = true;
    }
    const way: Record<Case['way'], Does> = {
      'it arrives': 'takes',
      'the start is refused': 'refuses',
      'the start fails': 'keeps',
      'the ferret is gone': 'is gone',
      'it is not confirmed': 'never confirms',
    };
    does.set(each.ferret, way[each.way]);
  }
  await look();
  // It was started for the reply and ended at once: stopped anew, with the reply in its queue.
  for (const each of where(({ way }) => way === 'the start fails')) await stands(each, now());
  await noneIsLost(all, 'after the looks');
  for (const each of where(({ stop }) => stop === 'after it arrived')) await stands(each, now());
  await noneIsLost(all, 'stopped after it arrived');

  later();
  for (const each of where(({ end }) => end === 'it runs' || end === 'it runs and is stopped again')) {
    await stands(each, undefined);
    does.set(each.ferret, 'takes');
    each.arrived ||= each.way === 'the start is refused' || each.way === 'the start fails';
  }
  for (const each of where(({ end }) => end === 'stopped')) {
    if (each.runs) await stands(each, now());
    does.set(each.ferret, 'refuses');
  }
  for (const each of where(({ end }) => end === 'deleted')) {
    await stands(each, FOR_GOOD);
    does.set(each.ferret, 'is gone');
  }
  await look();
  await noneIsLost(
    where(({ end }) => end !== 'as it is'),
    'at its end',
  );
  for (const each of where(({ end }) => end === 'it runs and is stopped again')) await stands(each, now());
  await noneIsLost(all, 'at the very end');

  // Ferretry starts again: the store alone says it, and the look at a start changes nothing.
  await rig.restart();
  await noneIsLost(all, 'after a restart');
  const known = new Map(all.map(({ ferret, runs, end }) => [ferret, { runs, end }]));
  const before = await allRows();
  for (const ferret of await rig.service().ferretsReplied())
    if (known.get(ferret)?.runs === true) await rig.service().ferretStands(ferret, async () => undefined);
  expect(await allRows()).toEqual(before);

  // A Later after the words wins, and what it was is what it is once that is over.
  const open = where(({ id }) => before.get(id)?.state === 'open');
  for (const { id } of open)
    await rig
      .service()
      .ownerAction('host', { action: 'snooze', ask: id, until: new Date(clock + DAY).toISOString() } as never, meta());
  const asleep = await allRows();
  expect(open.filter(({ id }) => asleep.get(id)?.waiting !== 'snoozed').map(({ name }) => name)).toEqual([]);
  later(2 * DAY);
  while ((await rig.service().wake()) > 0);
  await noneIsLost(all, 'awake again');
}, 120_000);

test('a ferret that was stopped while Ferretry was down: the look at a start says so', async () => {
  const id = await makeOne('its own item', 'f-wren');
  const { look } = delivery();
  later();
  await replyOn(id, 'Is it washable?');
  await look();
  await rig.restart();
  expect(await rig.service().ferretsReplied()).toEqual(['f-wren']);
  await rig.service().ferretStands('f-wren', async () => now());
  expect((await allRows()).get(id)?.reply?.state).toBe('stopped');
});

test('a question with words on it stays with the ferret that has them, though its task goes to another', async () => {
  const [asked, quiet] = [
    await makeOne('a question in its chat', 'f-wren'),
    await makeOne('a question in its chat', 'f-wren'),
  ];
  expect(await toTheirChats()).toBe(2);
  const { look } = delivery();
  later();
  await replyOn(asked, 'Is it washable?');
  await look();
  later();
  await rig.service().ferretStands('f-wren', async () => now());
  expect(await toTheirChats(() => 'f-finch')).toBe(1);
  const rows = await allRows();
  expect(rows.get(asked)?.reply).toMatchObject({ ferret: 'f-wren', state: 'stopped' });
  expect(rows.get(quiet)).toMatchObject({ chat: 'f-finch', waiting: 'owner' });
});
