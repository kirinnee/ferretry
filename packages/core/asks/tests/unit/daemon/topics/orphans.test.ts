/**
 * AN ITEM OR TOPIC WITH NO FERRET GETS ONE, and from then on it is that ferret's in every way: its list has it and an answer reaches it. Over the real store.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import type { AskId } from '../../../../contract/v2/index.ts';
import { giveOrphan, type OrphansDeps, orphansToTheirFerrets } from '../../../../daemon/lib/topics/orphans.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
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
const DAY = 86_400_000;
let rig: AsksRig;
let topics: TopicsService;
let clock = 0;
const now = (): Instant => new Date(clock).toISOString() as Instant;
beforeEach(async () => {
  clock = Date.parse('2026-12-28T20:00:00.000Z');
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
const meta = (by: string) => ({ requestId: crypto.randomUUID(), by });

const topic = async (by: string, title = 'Garden'): Promise<AskId> =>
  (
    await topics.createTopic(
      'asks',
      { topic: { title, premise: 'A garden.', context: '', tabs: [] } } as never,
      meta(by),
    )
  ).id;
const item = async (by: string, on?: AskId, title = 'The gate is mended', over: object = {}): Promise<AskId> =>
  (
    await topics.createItem(
      'asks',
      {
        item: { ...itemFile({ type: 'got-it', title, ...WORDS }), ...(on === undefined ? {} : { topic: on }), ...over },
      } as never,
      meta(by),
    )
  ).id;
/** As a build that did not know whose terminal it was left it: written by a hand, by no ferret. */
const nobodys = async (id: AskId): Promise<AskId> => {
  const done = await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: id, result: '{}' },
    statements: [
      {
        sql: "UPDATE asks SET from_ferret = NULL, raised_by = 'human', raiser = 'host' WHERE id = ?",
        params: [Number(id.slice(1))],
        expectChanges: 1,
      },
    ],
    changes: [],
  });
  expect(done.ok).toBe(true);
  return id;
};
const rowOf = async (id: AskId) => await rig.service().row(id);
const reply = async (id: AskId, given: object = { type: 'got-it', text: 'well done' }) => {
  const read = await topics.readAgenda(id, { existing: false });
  return await topics.answerAgenda('asks', id, { etag: read?.etag, reply: given } as never, meta('host'));
};
const look = async (over: Partial<OrphansDeps> = {}, answered = false) => {
  const told: string[] = [];
  const count = await orphansToTheirFerrets(
    {
      store: rig.store(),
      publish: { changed: ({ ask }) => void told.push(ask) },
      now,
      ferretsOf: async () => [],
      facts: async () => ({ ended: false }),
      nameOf: async ferret => ferret.slice(2),
      handedOver: rig.service().handedOver.bind(rig.service()),
      ...over,
    },
    answered,
  );
  return { count, told };
};

test('an item goes to the lead of its topic, once, and the owner’s answer then reaches that ferret', async () => {
  const on = await topic(WREN);
  const id = await item('host', on);
  expect(await rowOf(id)).toMatchObject({ from_ferret: null, raised_by: 'human' });
  const { version } = (await rowOf(id)) as { version: number };
  expect(await look()).toEqual({ count: 1, told: [id] });
  expect(await rowOf(id)).toMatchObject({
    from_ferret: WREN,
    raised_by: 'agent',
    raiser: WREN,
    version,
    state: 'open',
  });
  expect((await topics.ownAgendas(WREN)).map(each => each.id)).toEqual([id]);
  expect(await look()).toEqual({ count: 0, told: [] });
  // Words are an answer now too: before, they were refused.
  expect(await reply(id, { type: 'words', text: 'paint it green' })).toMatchObject({ told: WREN });
});

test('a topic goes to the one ferret whose items stand on it, and gives it to its items in the same look', async () => {
  const on = await topic(WREN);
  const its = await item(WREN, on);
  const alone = await item('host', on, 'The path is swept');
  await nobodys(on);
  expect((await look()).told).toEqual([on, alone]);
  expect([(await rowOf(on))?.from_ferret, (await rowOf(alone))?.from_ferret]).toEqual([WREN, WREN]);
  expect((await rowOf(its))?.from_ferret).toBe(WREN);
});

test('nobody is guessed: two ferrets on a topic, no topic and no task, two tasks', async () => {
  const on = await topic(WREN);
  await item(WREN, on);
  const other = await topic(FINCH, 'The roof');
  const theirs = await item(FINCH, other, 'The roof is dry');
  await rig.store().commit({
    request: { caller: 'test', requestId: 'over', digest: 'over', result: '{}' },
    statements: [
      {
        sql: 'UPDATE ask_objects SET topic_id = ? WHERE ask_id = ?',
        params: [Number(on.slice(1)), Number(theirs.slice(1))],
        expectChanges: 1,
      },
    ],
    changes: [],
  });
  await nobodys(on);
  await item('host', undefined, 'The path is swept');
  await item('host', undefined, 'The pond is clean', { links: { tasks: ['F1', 'F2'], artifacts: [] } });
  expect((await look({ ferretsOf: async () => [WREN] })).count).toBe(0);
});

test('a hundred newer ones nobody can be found for do not hide an older one that has a lead', async () => {
  const id = await item('host', await topic(WREN));
  const others = new Set<AskId>();
  for (let n = 0; n < 100; n += 1)
    others.add(
      (
        await topics.createItem(
          'asks',
          {
            item: itemFile({ type: 'got-it', title: `Path number ${String(n)} is swept`, ...WORDS }),
            newItem: { reason: 'another path' },
          } as never,
          meta('host'),
        )
      ).id,
    );
  expect(others.size).toBe(100);
  expect(await look()).toEqual({ count: 1, told: [id] });
});

test('an item with no lead goes to the ferret of its one task; to one that ended, or that cannot be read, nothing goes', async () => {
  const on = await topic(FINCH);
  const id = await item('host', on, 'The pond is clean', { links: { tasks: ['F1'], artifacts: [] } });
  const facts: OrphansDeps['facts'] = async ferret => ({ ended: ferret === FINCH });
  expect((await look({ facts })).count).toBe(0);
  expect((await look({ facts: async () => undefined, ferretsOf: async () => [WREN] })).count).toBe(0);
  expect(
    (await look({ facts: async () => Promise.reject(new Error('down')), ferretsOf: async () => [WREN] })).count,
  ).toBe(0);
  expect((await look({ facts, ferretsOf: async () => [WREN] })).told).toEqual([id]);
  expect((await rowOf(id))?.from_ferret).toBe(WREN);
});

test('one the owner answered with no result gets its ferret at the start of the daemon, as far back as 14 days, and stays answered', async () => {
  const on = await topic(WREN);
  const choice = {
    options: [
      { label: 'Oak', detail: 'It is hard.' },
      { label: 'Ash', detail: 'It bends.' },
    ],
    recommended: 'Oak',
    why: 'It lasts.',
  };
  const ask = async (title: string) => {
    const id = (
      await topics.createItem(
        'asks',
        { item: { ...itemFile({ type: 'choice', title, ...WORDS, ...choice }), topic: on } } as never,
        meta('host'),
      )
    ).id;
    const read = await topics.readAgenda(id, { existing: false });
    const { action } = read as unknown as { action: { options: { id: string }[] } };
    await reply(id, { type: 'choice', choice: action.options[0]?.id });
    return id;
  };
  const old = await ask('Which wood for the gate?');
  clock += 15 * DAY;
  const late = await ask('Which wood for the roof?');
  expect((await look()).count).toBe(0);
  expect((await look({}, true)).told).toEqual([late]);
  expect(await rowOf(late)).toMatchObject({ from_ferret: WREN, state: 'answered' });
  expect((await rowOf(old))?.from_ferret).toBeNull();
  expect((await topics.ownAgendas(WREN)).map(each => [each.id, each.state])).toEqual([[late, 'answered']]);
});

/** By the owner's hand; `told`: the items the page hears of. */
const give = async (id: AskId, ferret: string, ended?: boolean, told: string[] = []) =>
  await giveOrphan(
    {
      store: rig.store(),
      publish: { changed: ({ ask }) => void told.push(ask) },
      now,
      facts: async () => (ended === undefined ? undefined : { ended }),
      nameOf: async each => each.slice(2),
      handedOver: rig.service().handedOver.bind(rig.service()),
    },
    id,
    ferret,
    crypto.randomUUID(),
  );

interface Waiting {
  readonly ferret: string;
  readonly text: string;
  readonly at?: string;
  readonly hold?: true;
}
/** What waits in the outbox, as the drainer reads it. */
const waiting = async () => {
  const rows = await rig.store().rows<{ effect_id: string; payload: string }>({
    sql: 'SELECT effect_id, payload FROM outbox ORDER BY rowid LIMIT 10',
    params: [],
  });
  return rows.map(each => ({ id: each.effect_id, ...(JSON.parse(each.payload) as Waiting) }));
};
/** A choice nobody asked, and the owner presses the second answer. */
const woodAnswered = async (on?: AskId): Promise<AskId> => {
  const wood = {
    type: 'choice',
    options: [{ label: 'Oak' }, { label: 'Ash' }],
    recommended: 'Oak',
    why: 'It lasts longer.',
  };
  const title = 'Which wood for the gate?';
  const id = await item('host', on, title, itemFile({ title, ...WORDS, ...wood } as never));
  const read = await topics.readAgenda(id, { existing: false });
  const ash = (read as { action: { options: { id: string; label: string }[] } }).action.options[1]?.id;
  expect((await reply(id, { type: 'choice', choice: ash })) as object).not.toHaveProperty('told', WREN);
  return id;
};

test('an answer given while nobody read it is kept: it goes to the ferret the owner picks, and starts that one', async () => {
  const id = await woodAnswered();
  expect(await waiting()).toEqual([]);
  clock += 5 * 60_000;
  await give(id, WREN, false);
  const [told, ...more] = await waiting();
  expect(more).toEqual([]);
  // The time it was given to that ferret, not the time of the answer: a stop in between does not hold it back.
  expect(told).toMatchObject({ ferret: WREN, at: now() });
  expect(told?.hold).toBeUndefined();
  expect(told?.id).toStartWith('deliver:');
  for (const words of ['Which wood for the gate?', 'Ash']) expect(told?.text).toContain(words);
  expect(await topics.readAgenda(id, { existing: false })).toMatchObject({
    reply: { ferret: WREN, state: 'awaiting' },
  });
});

test('the same where its ferret is found: that one hears it when it runs, and is not started', async () => {
  const id = await woodAnswered(await topic(WREN));
  expect((await look({}, true)).told).toEqual([id]);
  expect(await waiting()).toMatchObject([{ ferret: WREN, hold: true }]);
  // Nothing was said on this one: nothing waits for anybody.
  await give(await item('host', undefined, 'The path is swept'), WREN, false);
  expect(await waiting()).toHaveLength(1);
});

test('the owner gives one to a ferret by hand: once, to one that is here, and nothing that has its ferret', async () => {
  const told: string[] = [];
  const alone = await item('host');
  const its = await item(FINCH, undefined, 'The roof is dry');
  await expect(give(alone, WREN, true)).rejects.toMatchObject({ code: 'invalid' });
  await expect(give(alone, WREN)).rejects.toMatchObject({ code: 'invalid' });
  await give(alone, WREN, false, told);
  expect(await rowOf(alone)).toMatchObject({ from_ferret: WREN, raiser: WREN, raised_by: 'agent' });
  for (const id of [alone, its]) await expect(give(id, WREN, false)).rejects.toMatchObject({ code: 'closed' });
  expect((await rowOf(its))?.from_ferret).toBe(FINCH);
  expect(told).toEqual([alone]);
});
