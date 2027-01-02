import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { itemFile } from '../../../../contract/testing/v2.ts';
import type { AskId } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/**
 * A NEW ROUND ON A TOPIC THAT WAS PUT AWAY. Amber leads the topic, birch (another ferret of the project) has an answered item on it. An open
 * question never stands on a shut topic: what a ferret closed opens again and its lead hears it in one line; what the owner closed, or anybody
 * deleted, stays shut, and the refusal names the way that reaches the owner; what was joined has its items at the end of the chain.
 */
let rig: AsksRig;
let topics: TopicsService;
let told: { to: string; text: string; sendId: string }[] = [];
let refuse = false;

beforeAll(async () => {
  rig = await asksRig();
  let tick = 0;
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: {
      now: () => {
        tick += 1;
        return new Date(Date.parse('2026-12-20T12:00:00.000Z') + tick * 1_000).toISOString();
      },
    },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
    nameOf: async ferret => (ferret === 'f-nobody' ? undefined : ferret.slice(2)),
    ferretFacts: async () => ({ ended: false, project: 'orchard', mode: 'interactive' }),
    tell: async (to, text, sendId) => {
      if (refuse) throw new Error('nobody there');
      told.push({ to, text, sendId });
    },
  });
});
afterAll(async () => await rig.dispose());

const by = (ferret: string) => ({ requestId: crypto.randomUUID(), by: ferret });
const topicOf = async (title: string, lead = 'f-amber'): Promise<AskId> =>
  (
    await topics.createTopic(
      'asks',
      { topic: { title, premise: 'What it is about.', context: '', tabs: [] }, urgency: 1 } as never,
      by(lead),
      undefined,
      { near: false },
    )
  ).id;
type Where = { readonly topic: string } | { readonly newTopic: string };
const wish = (where: Where, title: string) =>
  itemFile({
    ...where,
    title,
    type: 'choice',
    about: 'You asked for a small thing.',
    where: 'Not begun.',
    need: 'Say yes or no.',
    tabs: 'not-needed',
    options: [{ label: 'Build it' }, { label: 'No' }],
    recommended: 'Build it',
    why: 'Small.',
    after: 'Build it: I add it. No: nothing changes.',
  });
/** The next question of a thing that was built. */
const open = (where: Where, title: string) =>
  itemFile({
    ...where,
    title,
    type: 'choice',
    about: 'The small thing stands since this morning.',
    where: 'It stands, and one side is still open.',
    need: 'Say whether the open side is closed too.',
    tabs: 'not-needed',
    options: [{ label: 'Close it' }, { label: 'Leave it' }],
    recommended: 'Close it',
    why: 'The rain comes in there.',
    after: 'Close it: I close it. Leave it: nothing changes.',
  });
const answered = async (ferret: string, topic: string, title: string): Promise<AskId> => {
  const { id } = await topics.createItem('asks', { item: wish({ topic }, title) } as never, by(ferret), {
    near: false,
  });
  const read = await topics.readAgenda(id, { existing: false });
  await topics.answerAgenda(
    'asks',
    id,
    { etag: read?.etag, reply: { type: 'choice', choice: 'build-it' } } as never,
    by('host'),
  );
  return id;
};
/** The item written again after the answer, with its next question. */
const again = async (ferret: string, topic: string, id: AskId, title: string, meta = by(ferret)) => {
  const read = await topics.readAgenda(id, { existing: false });
  return await topics.replaceItem('asks', id, { etag: read?.etag, item: open({ topic }, title) } as never, meta);
};
const stateOf = async (topic: AskId) => (await topics.readTopic(topic, { existing: false }))?.state;
/** The open items that wait for the owner, as their Inbox asks for them. */
const inInbox = async (): Promise<readonly string[]> =>
  (await rig.service().find('agenda', { state: ['open'], limit: 100 })).rows
    .filter(row => row.waiting === 'owner')
    .map(row => row.id);

describe('a new round on a topic that was put away', () => {
  test('a ferret closed it: it opens again, the question is before the owner, and the lead hears it in one line, once', async () => {
    const shed = await topicOf('Shed one');
    const bench = await answered('f-birch', shed, 'Bench in the shed');
    expect(await topics.closeTopic('f-amber', shed, 'it stands')).toEqual({ closed: true });
    told = [];
    const meta = by('f-birch');
    await again('f-birch', shed, bench, 'Side of the bench', meta);
    expect(await stateOf(shed)).toBe('open');
    expect(await inInbox()).toContain(bench);
    expect(told.map(each => each.to)).toEqual(['f-amber']);
    expect(told[0]?.text).toBe(
      `#T${shed.slice(1)}, which was closed, is open again: birch has a new question on it (^${bench}). There is nothing for you to do; close it again when that is answered.`,
    );
    expect(told[0]?.sendId).toStartWith(`topic-reopened:${shed}:v`);
  });

  test('its lead’s own new round opens it as before, and nobody is told', async () => {
    const shed = await topicOf('Shed two');
    const roof = await answered('f-amber', shed, 'Roof of the shed');
    await topics.closeTopic('f-amber', shed, 'it stands');
    told = [];
    await again('f-amber', shed, roof, 'Side of the roof');
    expect([await stateOf(shed), told]).toEqual(['open', []]);
    // One that is open stays open, and that is no news either.
    const lamp = await answered('f-birch', shed, 'Lamp of the shed');
    await again('f-birch', shed, lamp, 'Side of the lamp');
    expect([await stateOf(shed), told]).toEqual(['open', []]);
  });

  test('a lead that cannot be told, and a ferret with no name, undo nothing', async () => {
    const shed = await topicOf('Shed three');
    const step = await answered('f-nobody', shed, 'Step of the shed');
    await topics.closeTopic('f-amber', shed, 'it stands');
    told = [];
    await again('f-nobody', shed, step, 'Side of the step');
    expect(told[0]?.text).toContain('is open again: another ferret has a new question on it');
    const door = await answered('f-birch', shed, 'Door of the shed');
    const rows = await topics.readAgenda(step, { existing: false });
    await topics.answerAgenda(
      'asks',
      step,
      { etag: rows?.etag, reply: { type: 'choice', choice: 'close-it' } } as never,
      by('host'),
    );
    await topics.closeTopic('f-amber', shed, 'it stands now');
    refuse = true;
    try {
      await again('f-birch', shed, door, 'Side of the door');
    } finally {
      refuse = false;
    }
    expect(await stateOf(shed)).toBe('open');
    expect(await inInbox()).toContain(door);
  });

  for (const [what, whose, shut] of [
    [
      'the owner closed',
      'The owner closed',
      async (topic: AskId) => void (await topics.closeTopic('host', topic, 'enough of it')),
    ],
    [
      'a ferret deleted',
      'amber deleted',
      async (topic: AskId) => void (await topics.deleteTopic('f-amber', topic, 'made twice')),
    ],
  ] as const)
    for (const who of ['f-birch', 'f-amber'])
      test(`${what} it: ${who} is refused, it stays shut, and the way the sentence names is before the owner`, async () => {
        const name = `${what} ${who}`;
        const shed = await topicOf(`Shed ${name}`);
        const shelf = await answered(who, shed, `Shelf ${name}`);
        await shut(shed);
        told = [];
        const said = await again(who, shed, shelf, `Side ${name}`).then(
          () => 'written',
          (error: Error) => error.message,
        );
        // Whose act it was, so nobody tries again, and the way that works.
        expect(said).toContain(`${whose} #T${shed.slice(1)} on `);
        expect(said).toContain('Something really new: a new topic.');
        expect([await stateOf(shed), told]).toEqual(['archived', []]);
        expect(await topics.readAgenda(shelf, { existing: false })).toMatchObject({ state: 'answered' });
        const next = open({ newTopic: `New ${name}` }, `Side ${name}`);
        const { id } = await topics.createItem('asks', { item: next } as never, by(who), { near: false });
        expect(await inInbox()).toContain(id);
      });

  test('it was joined into another: the question stands on the end of the chain, before the owner', async () => {
    const shed = await topicOf('Shed joined');
    const barn = await topicOf('Barn');
    const farm = await topicOf('Farm');
    const gate = await answered('f-birch', shed, 'Gate of the shed');
    await topics.joinTopics('host', barn, { from: [shed] });
    await topics.joinTopics('host', farm, { from: [barn] });
    await again('f-birch', shed, gate, 'Side of the gate');
    expect((await topics.readAgenda(gate, { existing: false }))?.topic).toBe(farm);
    expect([await stateOf(shed), await stateOf(barn), await stateOf(farm)]).toEqual(['archived', 'archived', 'open']);
    expect(await inInbox()).toContain(gate);
  });
});
