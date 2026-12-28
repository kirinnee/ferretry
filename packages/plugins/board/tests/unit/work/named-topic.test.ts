import { describe, expect, it } from 'bun:test';
import type { BoardProjectId, Task } from '../../../contract/index.ts';
import { topicsNamedIn } from '../../../daemon/lib/work/named-topic.ts';
import { NamedTopicsService } from '../../../daemon/lib/work/named-topics-service.ts';
import { workTask } from '../../support/work.ts';

const GARDEN = { id: 'A3', title: 'Garden' };
const SHOP = { id: 'A20', title: 'Garden shop' };
const SPEED = { id: 'A7', title: 'Speed (v2)' };
const PAGE = { id: 'A8', title: 'Check-out page' };
/** Every sign a pattern could read as more than itself stands in an open title here: the others are found beside them all the same. */
const SIGNS = { id: 'A11', title: '\\ ^ $ . * + ? ( ) [ ] { } | / - _ & ~ # @ ! % , : ; < = > ` " \'' };
const OPEN = [GARDEN, SHOP, SPEED, PAGE, SIGNS];
const named = (message: string, open = OPEN): readonly string[] => [...topicsNamedIn(message, open)].sort();

describe('which open topic a message names', () => {
  it.each([
    ['its number', 'Say one day ago, on #T20 please.', ['A20']],
    ['its number without the sign', 'topic t20: say one day ago', ['A20']],
    ['its whole title after "topic"', 'For the topic Garden shop: say one day ago.', ['A20']],
    ['its whole title in quotes, in any case', 'on the topic “garden  SHOP”', ['A20']],
    ['its whole title before "topic"', 'this belongs to the Garden topic', ['A3']],
    ['its title behind a #', '#Speed (v2) make it faster', ['A7']],
    ['its title with a hyphen', 'for the topic Check-out page: a bigger button', ['A8']],
    ['its title made of signs', `the topic ${SIGNS.title}`, ['A11']],
    ['two of them', 'for #T3 and #T20', ['A20', 'A3']],
  ])('should take %s', (_how, message, ids) => {
    expect(named(message)).toEqual(ids);
  });
  it.each([
    ['a title that is only a word of the wish', 'the garden shop is slow'],
    ['a part of a title', 'for the topic shop'],
    ['another number that begins the same', 'as in #T200'],
    ['a word that only looks like its number', 'fix the T20 plug'],
    ['one he rules out', 'not on the topic Garden, please'],
    ['one it is to stand on instead of', 'a new one instead of #T3'],
    ['one in a line he quotes', '> for the topic Garden\nWhat is that?'],
    ['nothing at all', ''],
  ])('should take none: %s', (_how, message) => {
    expect(named(message)).toEqual([]);
  });
  it('should take both of two topics with one title: nobody knows which', () => {
    expect(named('the topic Garden', [GARDEN, { id: 'A9', title: 'garden' }])).toEqual(['A3', 'A9']);
  });
});

const HERE = 'p1' as BoardProjectId;
const THERE = 'p2' as BoardProjectId;
const task = { ...workTask({ stage: 'triage' }, { id: 'F1' }), projectId: HERE } as Task;
const row = (id: string, title: string, over: object = {}) => ({ id, title, raiser: 'f7', ...over });

const world = (messages: readonly string[] | Error, over: object = {}) => {
  const its = {
    rows: [row('A20', 'Garden shop'), row('A3', 'Garden'), row('A30', 'Garden shop', { raiser: 'f8' })],
    projects: { A30: [THERE] } as Record<string, readonly BoardProjectId[]>,
    lead: undefined as string | undefined,
    ...over,
  };
  const topics = new NamedTopicsService({
    open: async () => its.rows,
    leadOf: async () => its.lead,
    ownerFor: async () => {
      if (messages instanceof Error) throw messages;
      return messages;
    },
    projectsOn: async id => new Set(its.projects[id] ?? []),
    projectOf: async ferret => (ferret === 'f7' ? HERE : THERE),
  });
  return { of: async (topic: string) => await topics.named('lead', task, topic) };
};

describe('whether a ferret may put its task on a topic it did not raise', () => {
  it('should be yes when his message names it and no other of this project, under the topic’s own lead', async () => {
    expect(await world(['For the topic Garden shop: say one day ago.']).of('A20')).toEqual({
      ref: { ferret: 'f7', id: 'A20' },
    });
    expect(await world(['on #T20'], { lead: 'f9' }).of('A20')).toEqual({ ref: { ferret: 'f9', id: 'A20' } });
  });
  it.each([
    ['his message names none', ['Say one day ago.'], 'A20', "the owner's message does not name the topic #T20"],
    ['he wrote nothing', [], 'A20', "the owner's message does not name the topic #T20"],
    ['he names another', ['on #T3'], 'A20', "the owner's message does not name the topic #T20"],
    ['he names two', ['for #T3 and #T20'], 'A20', "the owner's message fits more than one open topic (#T20, #T3)"],
    ['it is of another project', ['on #T30'], 'A30', '#T30 is a topic of another project'],
    ['it is closed or not there', ['on #T99'], 'A99', '#T99 is not an open topic you can use'],
  ])('should be no when %s', async (_case, messages, topic, why) => {
    expect(await world(messages).of(topic)).toEqual({ why });
  });
  it('should be no for two topics with one title in this project, and yes once he says the number', async () => {
    const twice = { rows: [row('A20', 'Garden shop'), row('A21', 'Garden shop')] };
    expect(await world(['the topic Garden shop'], twice).of('A20')).toEqual({
      why: "the owner's message fits more than one open topic (#T20, #T21)",
    });
    expect(await world(['the topic Garden shop', 'I mean #T21'], twice).of('A21')).toEqual({
      ref: { ferret: 'f7', id: 'A21' },
    });
  });
  it('should read the project off the tasks on it before that of the ferret that raised it', async () => {
    expect(await world(['on #T20'], { projects: { A20: [THERE] } }).of('A20')).toEqual({
      why: '#T20 is a topic of another project',
    });
  });
  it('should throw, and never say no, when what he wrote cannot be read', async () => {
    await expect(world(new Error('the chat is busy')).of('A20')).rejects.toThrow('the chat is busy');
  });
});
