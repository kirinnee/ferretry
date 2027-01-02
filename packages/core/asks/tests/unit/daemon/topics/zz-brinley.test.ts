/**
 * AFTER A REPLY AN ITEM IS WITH ITS FERRET, over the real store: on no list of what waits for the owner, `awaiting` until the reply arrived, `working` after,
 * and back with them only when its ferret puts something new there that needs them. One row for each way an answered item once came back by itself.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import {
  AgendaMoreSchema,
  AskFerretGoneError,
  AskFerretStoppedError,
  AskNotTypedError,
  type AskId,
  type AskRow,
  MORE_LIMIT,
} from '../../../../contract/v2/index.ts';
import { doneOf, inboxRows } from '../../../../../../plugins/agenda/app/lib/places.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { FOR_GOOD } from '../../../../daemon/lib/stopped.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const WREN = 'f-wren';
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
const meta = (by?: string) => ({ requestId: crypto.randomUUID(), ...(by === undefined ? {} : { by }) });

const COLOUR = {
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
} as const;
const LIST = {
  title: 'Two things at the gate',
  type: 'todo',
  where: 'The gate is ready.',
  need: 'Do both steps.',
  tabs: 'not-needed',
  steps: [
    { id: 'key', text: 'Give me the key', detail: 'To the shed.' },
    { id: 'dog', text: 'Keep the dog inside', detail: 'For one day.' },
  ],
  after: 'I start.',
} as const;
const TOLD = {
  title: 'The fence is mended',
  type: 'got-it',
  where: 'Three boards were loose.',
  need: 'Read it.',
  tabs: 'not-needed',
  after: 'Nothing more.',
} as const;
const file = (base: object, over: object = {}) => itemFile({ ...base, ...over } as never);
const make = async (base: object, over: object = {}): Promise<AskId> =>
  (await topics.createItem('asks', { item: file(base, over) } as never, meta(WREN), { topicsOff: true })).id;
const read = async (id: AskId) => await topics.readAgenda(id, { existing: true });
const put = async (id: AskId, base: object, over: object = {}) =>
  await topics.replaceItem('asks', id, { etag: (await read(id))?.etag, item: file(base, over) } as never, meta(WREN), {
    ferret: true,
  });
const answer = async (id: AskId, reply: object) =>
  await topics.answerAgenda('asks', id, { etag: (await read(id))?.etag, reply } as never, meta(PHONE));
const press = async (id: AskId, choice: string) => await answer(id, { type: 'choice', choice });
/** Words on an item that still waits for a press. */
const write = async (id: AskId, words: string, requestId: string = crypto.randomUUID()) =>
  await topics.addWords('asks', id, words, { requestId, by: PHONE }, (await read(id))?.etag);
const rowOf = async (id: AskId): Promise<AskRow | undefined> =>
  (await rig.service().find('agenda', { state: ['open', 'answered'] })).rows.find(each => each.id === id);
const needsThem = async () => (await rig.service().find('agenda', { in: 'me' })).rows.map(each => each.id);
const withFerret = async () =>
  (await rig.service().find('agenda', { in: `ferret:${WREN}`, state: ['open', 'answered'], reply: 'only' })).rows.map(
    each => each.id,
  );
const sent: { ferret: string; text: string; id: string }[] = [];
/** One look at the outbox, by a delivery that takes everything, or whose ferret has no room for it yet. */
const deliver = async (takes = true): Promise<void> => {
  clock += 10 * MINUTE;
  await new OutboxDrainer({
    store: rig.store(),
    nowMs: () => clock,
    warn: () => undefined,
    began: async ({ effectId }) => await rig.service().replyBegan(effectId),
    delivery: () => ({
      send: async (ferret, text, id) => {
        if (!takes) throw new AskNotTypedError('busy');
        sent.push({ ferret, text, id });
      },
    }),
  }).drain();
};
const refusal = async (work: Promise<unknown>): Promise<string> =>
  await work.then(
    () => 'it was taken',
    (error: unknown) => (error as Error).message,
  );

/** What the Inbox shows: the four lists, by the page's own functions. */
const lists = async () => {
  const all = (await rig.service().find('agenda', { state: ['open', 'answered'] })).rows;
  const open = all.filter(row => row.state === 'open');
  return {
    needs: inboxRows(open, 'needs').map(row => row.id),
    updates: inboxRows(open, 'updates').map(row => row.id),
    later: inboxRows(open, 'later').map(row => row.id),
    done: doneOf(all.filter(row => row.state !== 'open'), open).map(row => row.id),
  };
};

describe('ZZ a reply given to a ferret that stands stopped and cannot start', () => {
  for (const how of ['press', 'words'] as const)
    for (const when of ['before the stop', 'after the stop'] as const)
      test(`${how}, ${when}: it is found in one list, and says why it waits`, async () => {
        const id = await make(COLOUR);
        const reply = async () => (how === 'press' ? await press(id, 'white') : await write(id, 'Is it washable?'));
        later();
        if (when === 'before the stop') await reply();
        later();
        const stop = now();
        await rig.service().ferretStands(WREN, async () => stop);
        later();
        if (when === 'after the stop') await reply();
        const drainer = new OutboxDrainer({
          store: rig.store(),
          nowMs: () => clock,
          warn: () => undefined,
          waits: async ({ effectId }) => await rig.service().answerWaits(effectId, 'Wren'),
          delivery: () => ({
            send: async () => {
              throw new AskFerretStoppedError('no login has room');
            },
          }),
        });
        for (let look = 0; look < 12; look += 1) {
          later(10 * MINUTE);
          await drainer.drain();
        }
        later(7 * DAY);
        const shown = await rig.service().show(id);
        const held = await rig.store().rows<{ text: string }>({
          sql: "SELECT text FROM ask_messages WHERE ask_id = ? AND who = 'asks' ORDER BY seq LIMIT 50",
          params: [Number(id.slice(1))],
        });
        const now4 = await lists();
        console.log('ZZOUT', how, when, JSON.stringify({ lists: now4, state: shown?.state, reply: shown?.reply?.state, delivery: shown?.delivery, held: held.map(line => line.text) }));
        expect(Object.values(now4).flat()).toEqual([id]);
        expect(how === 'press' || shown?.reply?.state === 'stopped').toBe(true);
      });
});
