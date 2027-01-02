/** AN OPEN ITEM GOES TO THE FERRET THAT TOOK OVER ITS TASK, when the one that asked stays stopped. Over the real store. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import type { AskId } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { itemsGoWithTheirTask, STAYS_STOPPED_MS } from '../../../../daemon/lib/topics/taken-over.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const WREN = 'f-wren';
/** What every item of these rows says. */
const WORDS = {
  where: 'It is done since this morning.',
  need: 'Look at it.',
  tabs: 'not-needed',
  after: 'Nothing more.',
};
const FINCH = 'f-finch';
const START = Date.parse('2026-12-28T20:00:00.000Z');
let rig: AsksRig;
let topics: TopicsService;
let clock = START;
const now = (): Instant => new Date(clock).toISOString() as Instant;
beforeEach(async () => {
  clock = START;
  rig = await asksRig({ now });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: () => 'unavailable',
  });
});
afterEach(async () => await rig.dispose());

const item = async (tasks: readonly string[], by = WREN): Promise<AskId> =>
  (
    await topics.createItem(
      'asks',
      {
        item: {
          ...itemFile({ type: 'got-it', title: `The gate ${tasks.join(' ')}`, ...WORDS }),
          links: { tasks, artifacts: [] },
        },
      } as never,
      { requestId: crypto.randomUUID(), by },
      { near: false },
    )
  ).id;
const look = async (
  tasks: Readonly<Record<string, readonly string[]>>,
  stopped: Readonly<Record<string, number>> = { [WREN]: START - STAYS_STOPPED_MS },
  ended: readonly string[] = [],
) =>
  await itemsGoWithTheirTask({
    store: rig.store(),
    publish: { changed: () => {} },
    now,
    ferretsOf: async task => tasks[task] ?? [],
    facts: async ferret => {
      const at = stopped[ferret];
      return { ended: ended.includes(ferret), ...(at === undefined ? {} : { stoppedAt: new Date(at).toISOString() }) };
    },
    nameOf: async ferret => ferret.slice(2),
  });
const whose = async (id: AskId) => (await rig.service().row(id))?.from_ferret;

test('it is the new one’s: its list, its page and the answer, and the old one hears nothing', async () => {
  const id = await item(['F1']);
  const before = (await rig.service().row(id))?.version;
  expect(await look({ F1: [FINCH] })).toBe(1);
  expect(await rig.service().row(id)).toMatchObject({ from_ferret: FINCH, raiser: FINCH, version: before });
  const read = await topics.readAgenda(id, { existing: false });
  expect(read?.given).toBe('Given to finch: wren asked it and is stopped, and finch has its task now.');
  expect([(await topics.ownAgendas(WREN)).length, (await topics.ownAgendas(FINCH)).length]).toEqual([0, 1]);
  const sent = await topics.answerAgenda(
    'asks',
    id,
    { etag: read?.etag, reply: { type: 'words', text: 'paint it green' } } as never,
    { requestId: crypto.randomUUID(), by: 'host' },
  );
  expect(sent).toMatchObject({ told: FINCH });
  expect(await look({ F1: [FINCH] })).toBe(0);
});

test('it stays where it is: the old one runs, stopped a moment ago, still has the task, or nobody living leads it', async () => {
  const id = await item(['F1']);
  expect(await look({ F1: [FINCH] }, {})).toBe(0);
  expect(await look({ F1: [FINCH] }, { [WREN]: START - STAYS_STOPPED_MS + 1 })).toBe(0);
  expect(await look({ F1: [WREN] })).toBe(0);
  expect(await look({ F1: [FINCH, WREN] })).toBe(0);
  expect(await look({})).toBe(0);
  expect(await look({ F1: [FINCH] }, undefined, [FINCH])).toBe(0);
  expect(await whose(id)).toBe(WREN);
});

test('one the owner wrote on stays with the ferret that was told, until that one writes on it', async () => {
  const id = await item(['F1']);
  clock += 60_000;
  const { etag } = (await topics.readAgenda(id, { existing: false })) as { etag: string };
  await topics.addWords('asks', id, 'is it dry?', { requestId: crypto.randomUUID(), by: 'host' }, etag);
  expect(await look({ F1: [FINCH] })).toBe(0);
  expect(await whose(id)).toBe(WREN);
});

test('an item about two tasks or none stays, and so does one that holds the yes to a plan', async () => {
  const two = await item(['F1', 'F2']);
  const none = await item([]);
  const holds = await item(['F3']);
  await rig.store().commit({
    request: { caller: 'test', requestId: 'hang', digest: 'hang', result: '{}' },
    statements: [
      {
        sql: "INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES ('#on', '9000', ?)",
        params: [Number(holds.slice(1))],
        expectChanges: 1,
      },
    ],
    changes: [],
  });
  expect(await look({ F1: [FINCH], F2: [FINCH], F3: [FINCH] })).toBe(0);
  for (const id of [two, none, holds]) expect(await whose(id)).toBe(WREN);
});
