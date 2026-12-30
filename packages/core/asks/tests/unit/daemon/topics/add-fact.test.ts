import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ItemFact } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/** A fact the program knows goes on the item a ferret told its result in: no word of the ferret is lost, and the owner gets the press. */
const NOW = () => new Date().toISOString();
const LINE = 'The change lies in the folder, not committed.';
const FACT: ItemFact = {
  line: LINE,
  offer: {
    need: 'Commit it now, or leave it?',
    options: [
      { label: 'Commit it', detail: 'Its ferret commits this change.' },
      { label: 'Leave it', detail: 'It stays as it is.' },
    ],
    why: 'Until then the change is only in the folder.',
    after: 'Its ferret commits it and tells you.',
  },
};
let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: idle,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown) =>
  await call({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

interface Read {
  readonly state: string;
  readonly etag: string;
  readonly agenda: {
    readonly premise: string;
    readonly whereWeAre: string;
    readonly context: string;
    readonly rounds: readonly {
      readonly action: { readonly type: string; readonly options?: readonly { id: string }[] };
    }[];
  };
  readonly page?: { readonly type: string };
}
let made = 0;
/** An item of a ferret of its own, on a topic of its own; and what is read of it. */
const world = async (over: Record<string, unknown> = {}, plain?: Record<string, unknown>) => {
  made += 1;
  const ferret = `f-fact-${String(made)}`;
  const lead = agentIn(ferret);
  const topic = (
    jsonBody(
      await send('POST', '/v1/topics', lead, { topic: { title: `Topic ${String(made)}`, premise: 'P', tabs: [] } }),
    ) as { id: string }
  ).id;
  const item = itemFile({
    ...{ topic, title: 'One seed reader', type: 'got-it', about: 'You asked for one way to read the seeds.' },
    ...{
      where: 'Both scripts read them through one file.',
      need: 'Press Got it.',
      tabs: 'not-needed',
      after: 'Nothing more.',
    },
    ...over,
  });
  const body = plain === undefined ? { item } : { agenda: { title: 'One seed reader', topic, ...plain } };
  const answer = await send('POST', '/v1/agendas', lead, body);
  expect([answer.status, answer.status === 200 ? '' : JSON.stringify(answer.body)]).toEqual([200, '']);
  const { id } = jsonBody(answer) as { id: string };
  const read = async () => jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as unknown as Read;
  const reply = async (said: object) =>
    expect(
      (await send('POST', `/v1/agendas/${id}/answer`, human, { etag: (await read()).etag, reply: said })).status,
    ).toBe(200);
  let asked = 0;
  const add = async (fact: ItemFact = FACT, by = ferret) => {
    asked += 1;
    return await topics.addFact(id as never, fact, { requestId: `fact-${id}-${String(asked)}`, by });
  };
  return { id, lead, read, reply, add };
};

describe('a fact on the item a ferret told its result in', () => {
  test('stands before its words, and its Got it becomes the choice', async () => {
    const w = await world();
    expect(await w.add()).toBe(true);
    const after = await w.read();
    expect(after.state).toBe('open');
    expect(after.agenda.whereWeAre).toBe(
      `${LINE}\n\nBoth scripts read them through one file.\n\nCommit it now, or leave it?`,
    );
    expect(after.agenda.premise).toBe('You asked for one way to read the seeds.');
    expect(after.page).toMatchObject({ type: 'choice' });
    expect(after.agenda.rounds).toHaveLength(1);
    expect(after.agenda.rounds[0]?.action).toMatchObject({ type: 'choice', recommended: 'commit-it' });
    expect(after.agenda.rounds[0]?.action.options?.map(option => option.id)).toEqual(['commit-it', 'leave-it']);
    // His press is taken like any other.
    await w.reply({ type: 'choice', choice: 'commit-it' });
    expect((await w.read()).state).toBe('answered');
    // Once he answered that, nothing is put on it again.
    expect(await w.add()).toBe(false);
  });

  test('an item he put away with Got it comes back with it, once', async () => {
    const w = await world();
    await w.reply({ type: 'got-it' });
    expect(await w.add()).toBe(true);
    const after = await w.read();
    expect(after.state).toBe('open');
    expect(after.agenda.rounds.map(round => round.action.type)).toEqual(['got-it', 'choice']);
  });

  test('a Got it that said nothing but its press is named by its title: an item that asks says something first', async () => {
    const w = await world({ where: '', need: 'Press Got it.' });
    const { line: _line, ...offerOnly } = FACT;
    expect(await w.add(offerOnly)).toBe(true);
    expect((await w.read()).agenda.whereWeAre).toBe('One seed reader\n\nCommit it now, or leave it?');
  });

  test('the line "You asked:" at the end of the Got it stays above the offer, which is the need', async () => {
    const w = await world({ need: 'You asked: how does the bus go?' });
    expect(await w.add()).toBe(true);
    expect((await w.read()).agenda.whereWeAre).toBe(
      `${LINE}\n\nBoth scripts read them through one file.\n\nYou asked: how does the bus go?\n\nCommit it now, or leave it?`,
    );
  });

  test('what the ferret needed besides the Got it stays', async () => {
    const where = 'word '.repeat(60).trim();
    const w = await world({ where, need: 'Look at the page once. Then press Got it.' });
    expect(await w.add()).toBe(true);
    const after = await w.read();
    expect(after.agenda.whereWeAre).toBe(
      `${LINE}\n\n${where}\n\nLook at the page once.\n\nCommit it now, or leave it?`,
    );
  });

  test('a question of its own keeps its presses and gets the line alone', async () => {
    const w = await world({
      ...{ type: 'choice', options: [{ label: 'Red' }, { label: 'Blue' }], recommended: 'Red', why: 'It is seen.' },
      need: 'Pick the color.',
    });
    expect(await w.add()).toBe(true);
    const after = await w.read();
    expect(after.agenda.whereWeAre.startsWith(LINE)).toBe(true);
    expect(after.agenda.rounds[0]?.action.options?.map(option => option.id)).toEqual(['red', 'blue']);
    expect(after.agenda.whereWeAre.endsWith('\n\nPick the color.')).toBe(true);
    // Without a line there is nothing to add to it, and once answered it stays as he answered it.
    const { line: _line, ...offerOnly } = FACT;
    expect(await w.add(offerOnly)).toBe(false);
    await w.reply({ type: 'choice', choice: 'red' });
    expect(await w.add()).toBe(false);
  });

  test('an agenda written the older way keeps every word', async () => {
    const long = 'The long story. '.repeat(30).trim();
    const w = await world(undefined, {
      ...{ premise: 'You asked for one way.', context: long, whereWeAre: 'It is one way now.' },
      rounds: [{ action: { type: 'got-it' }, after: 'Nothing.' }],
    });
    expect(await w.add()).toBe(true);
    const after = await w.read();
    expect(after.agenda.whereWeAre).toBe(`${LINE}\n\n${long}\n\nCommit it now, or leave it?`);
    expect(after.page).toMatchObject({
      overview: [
        { label: 'Context', text: 'You asked for one way.' },
        { label: 'Where we are', text: 'It is one way now.' },
      ],
    });
  });

  test('an item he dismissed stays away', async () => {
    const w = await world();
    await rig
      .service()
      .view('asks')
      .ownerAction({ action: 'dismiss', ask: w.id as never }, { requestId: `dismiss-${w.id}`, by: 'host' });
    expect((await w.read()).state).toBe('dismissed');
    expect(await w.add()).toBe(false);
    expect((await w.read()).state).toBe('dismissed');
  });

  test('is written only for the ferret whose item it is, and never cuts a word', async () => {
    const w = await world();
    expect(await w.add(FACT, 'f-somebody-else')).toBe(false);
    expect(await topics.addFact('A999999' as never, FACT, { requestId: 'none', by: 'f' })).toBe(false);
    const full = 'word '.repeat(478).trim();
    const tight = await world({ where: full, need: undefined });
    expect(await tight.add()).toBe(false);
    expect((await tight.read()).agenda.whereWeAre).toBe(full);
  });
});
