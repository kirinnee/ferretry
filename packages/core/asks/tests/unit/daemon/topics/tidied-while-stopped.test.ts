/**
 * A FERRET THAT WAS STOPPED hears ONE line at its next start, however many topics and items of it another lead closed or joined meanwhile: the same
 * words each time, one send id per ferret and per stop. The owner's own close keeps its line. On a real `asks.sqlite`, made-up names.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { type AskId, TidyLinesSchema } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const HOUR = 3_600_000;
const START = Date.parse('2026-12-29T09:00:00.000Z');
const WORDS =
  'While you were stopped, another lead of your project closed or joined topics or items of yours. See which: fy topic ls';
interface Facts {
  readonly ended: boolean;
  readonly stoppedAt?: string;
  readonly project?: string;
  readonly parent?: string;
}
interface Told {
  readonly ferret: string;
  readonly text: string;
  readonly sendId: string;
}

let rig: AsksRig;
let topics: TopicsService;
let now = START;
let facts: Record<string, Facts> = {};
let told: Told[] = [];
let failTell = false;
const clock = { now: () => new Date(now).toISOString() };
const stopped = (hours: number, more: Partial<Facts> = {}): Facts => ({
  ended: false,
  project: 'garden',
  stoppedAt: new Date(START - hours * HOUR).toISOString(),
  ...more,
});
const living = (more: Partial<Facts> = {}): Facts => ({ ended: false, project: 'garden', ...more });

beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
    isHelper: async ferret => facts[ferret]?.parent !== undefined,
    isLeadOf: async (lead, ferret) => facts[ferret]?.parent === lead,
    nameOf: async ferret => `Name-${ferret}`,
    ferretFacts: async ferret => facts[ferret],
    projectOf: async ferret => facts[ferret]?.project,
    tell: async (ferret, text, sendId) => {
      if (failTell) throw new Error('the outbox is down');
      told.push({ ferret, text, sendId });
    },
  });
});
beforeEach(() => {
  now = START;
  facts = { nora: living() };
  told = [];
  failTell = false;
});
afterAll(async () => await rig.dispose());

const sign = (): string => `n${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`;
const meta = (by: string) => ({ requestId: crypto.randomUUID(), by });
const topicOf = async (by: string): Promise<AskId> => {
  const own = `${sign()} ${sign()} ${sign()}`;
  const topic = { title: own, premise: `About ${own}`, tabs: [] };
  return (await topics.createTopic('asks', { topic }, meta(by))).id;
};
const itemOf = async (by: string, on: AskId): Promise<AskId> => {
  const item = {
    topic: on,
    title: `Item ${sign()} ${sign()}`,
    type: 'choice',
    overview: [{ label: 'Context', text: `Why: ${sign()} ${sign()}` }],
    now: `Two plants fit the bed. ${sign()}\n\nPick the one you want.`,
    tabs: 'not-needed',
    options: [{ label: 'Beans' }, { label: 'Peas' }],
    recommended: 'Beans',
    why: 'They grow faster.',
    after: 'Then it is bought.',
    links: { tasks: ['F12'], artifacts: [] },
  };
  return (await topics.createItem('asks', { item } as never, meta(by), { near: false })).id;
};
const stateOf = async (id: AskId) => (await rig.store().ask(Number(id.slice(1))))?.state;
const toZeus = () => told.filter(each => each.ferret === 'zeus');

describe('what a stopped ferret is told', () => {
  test('thirty topics of one stopped ferret closed: ONE line, the same words, one send id for the stop', async () => {
    facts.zeus = stopped(73);
    for (let each = 0; each < 30; each += 1) {
      const left = await topicOf('zeus');
      expect(await topics.closeTopic('nora', left, 'nobody leads it')).toEqual({ closed: true });
    }
    expect(toZeus().map(line => line.text)).toEqual(Array(toZeus().length).fill(WORDS));
    expect(new Set(toZeus().map(line => line.sendId))).toEqual(new Set([`tidied:zeus:${facts.zeus.stoppedAt}`]));
  });

  test('closed, then taken back before it starts: the line says nothing of a state, and the topic reads open', async () => {
    facts.zeus = stopped(73);
    const left = await topicOf('zeus');
    await topics.closeTopic('nora', left, 'nobody leads it');
    await topics.openTopic('nora', left);
    expect(toZeus().every(line => line.text === WORDS)).toBe(true);
    expect(toZeus().length).toBeGreaterThan(0);
    expect(await stateOf(left)).toBe('open');
  });

  test('a join of its topic and of its item says the same words under the same send id', async () => {
    facts.zeus = stopped(73);
    const [leftTopic, minePlace] = [await topicOf('zeus'), await topicOf('nora')];
    const [theirs, mine] = [await itemOf('zeus', await topicOf('zeus')), await itemOf('nora', minePlace)];
    await topics.joinTopics('nora', minePlace, { from: [leftTopic], why: 'one garden' });
    await topics.joinItems('nora', mine, { from: [theirs], why: 'one garden' });
    expect(toZeus().length).toBeGreaterThan(0);
    expect(toZeus().every(line => line.text === WORDS)).toBe(true);
    expect(new Set(toZeus().map(line => line.sendId)).size).toBe(1);
  });

  test('started and stopped again: a new stop is a new line', async () => {
    facts.zeus = stopped(73);
    await topics.closeTopic('nora', await topicOf('zeus'), 'x');
    facts.zeus = stopped(80);
    await topics.closeTopic('nora', await topicOf('zeus'), 'y');
    expect(new Set(toZeus().map(line => line.sendId)).size).toBe(2);
  });

  test('the OWNER’s own close keeps its own line, and a living lead keeps the line of the act', async () => {
    facts.zeus = stopped(73);
    await topics.closeTopic('host', await topicOf('zeus'), undefined);
    expect(toZeus().map(line => line.text)).toEqual([expect.stringContaining('owner closed')]);
    told = [];
    facts.zeus = living({ parent: 'nora' });
    await topics.closeTopic('nora', await topicOf('zeus'), 'done');
    expect(toZeus().map(line => line.text)).not.toContain(WORDS);
    expect(toZeus()).toHaveLength(1);
  });
});

describe('what the ferret reads when it runs again (GET /v1/tidy?ferret=)', () => {
  const read = async (ferret: string, by: string) =>
    (await topics.tidyLines({ ferret, by })) as Awaited<ReturnType<typeof topics.tidyLines>> & {
      readonly more: number;
    };

  test('only what OTHER ferrets did to its own things, five newest, the rest counted; what was taken back is gone', async () => {
    facts.hermes = stopped(73);
    facts.mara = stopped(73);
    const made: AskId[] = [];
    for (let each = 0; each < 12; each += 1) {
      const left = await topicOf('hermes');
      made.push(left);
      now += 1000;
      await topics.closeTopic('nora', left, 'nobody leads it');
    }
    // The owner's own close of one of its topics has its own line: not in this block. A topic of another ferret is not its.
    await topics.closeTopic('host', await topicOf('hermes'), undefined);
    now += 1000;
    await topics.closeTopic('nora', await topicOf('mara'), 'tidy');
    const first = await read('hermes', 'hermes');
    // The page's own reader takes an answer that carries the count.
    expect(TidyLinesSchema.safeParse(first).success).toBe(true);
    expect(first.lines).toHaveLength(5);
    expect(first.more).toBe(7);
    expect(first.lines.every(line => line.kind === 'closed' && line.byName === 'Name-nora')).toBe(true);
    // Newest first, and an Undo takes a line away.
    expect(first.lines[0]?.ask).toBe(made[11]);
    await topics.openTopic('nora', made[11] as AskId);
    expect((await read('hermes', 'hermes')).lines[0]?.ask).toBe(made[10]);
  });

  test('a ferret asks for itself or those below it; another’s is answered with nothing; an act 20 days ago still stands, 31 days ago it is gone', async () => {
    facts.iris = stopped(73, { parent: 'nora' });
    facts.mara = living();
    await topics.closeTopic('nora', await topicOf('iris'), 'x');
    expect((await read('iris', 'iris')).lines).toHaveLength(1);
    expect((await read('iris', 'nora')).lines).toHaveLength(1);
    expect(await read('iris', 'mara')).toEqual({ lines: [], more: 0 });
    now += 20 * 24 * HOUR;
    expect((await read('iris', 'iris')).lines).toHaveLength(1);
    now += 11 * 24 * HOUR;
    expect(await read('iris', 'iris')).toEqual({ lines: [], more: 0 });
  });
});

describe('a failure to tell', () => {
  test('never undoes the close: the topic is closed all the same', async () => {
    facts.zeus = stopped(73);
    failTell = true;
    const left = await topicOf('zeus');
    expect(await topics.closeTopic('nora', left, 'nobody leads it')).toEqual({ closed: true });
    expect(await stateOf(left)).toBe('archived');
    expect(told).toEqual([]);
  });
});
