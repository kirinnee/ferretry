/**
 * WHAT A FERRET THAT STOPPED LEFT: stopped for 72 hours it counts as gone for tidying, whatever keeps it out of the archive (an open topic does), so a
 * lead of its project closes and joins its topics and items; deleting stays for one that ended for good. On a real `asks.sqlite`, made-up names.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AskId } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { human, routeDispatcher } from '../routes/support.ts';

const HOUR = 3_600_000;
const START = Date.parse('2026-12-29T09:00:00.000Z');
interface Facts {
  readonly ended: boolean;
  readonly stoppedAt?: string;
  readonly project?: string;
  readonly parent?: string;
}

let rig: AsksRig;
let topics: TopicsService;
let now = START;
let facts: Record<string, Facts> = {};
const clock = { now: () => new Date(now).toISOString() };
/** A ferret of the garden that stopped `hours` ago. */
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
  });
});
beforeEach(() => {
  now = START;
  facts = { nora: living() };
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
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    failure => failure,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};

describe('a lead that stopped', () => {
  test('at 71 hours what it left is refused, and nobody is told to write to it; at 73 hours a lead of its project closes and opens it', async () => {
    const left = await topicOf('zeus');
    facts.zeus = stopped(71);
    const early = await refusal(topics.closeTopic('nora', left, 'x'));
    expect(early).toContain('was led by Name-zeus, who is stopped: ask the owner');
    expect(early).toContain('72 hours');
    expect(early).not.toContain('write to');
    expect(await stateOf(left)).toBe('open');
    now = START + 2 * HOUR;
    expect(await topics.closeTopic('nora', left, 'nobody leads it')).toEqual({ closed: true });
    expect(await topics.openTopic('nora', left)).toEqual({ opened: true });
  });

  test('exactly 72 hours is enough, and a start in between begins them anew', async () => {
    const left = await topicOf('zeus');
    facts.zeus = living();
    expect(await refusal(topics.closeTopic('nora', left, 'x'))).toContain('write to Name-zeus');
    // Stopped again an hour ago, after it had been stopped for months.
    facts.zeus = stopped(1);
    expect(await refusal(topics.closeTopic('nora', left, 'x'))).toContain('who is stopped');
    facts.zeus = stopped(72);
    expect(await topics.closeTopic('nora', left, 'x')).toEqual({ closed: true });
  });

  test('its topic is joined into another, and the join is taken back', async () => {
    const left = await topicOf('zeus');
    const mine = await topicOf('nora');
    facts.zeus = stopped(71);
    expect(await refusal(topics.joinTopics('nora', mine, { from: [left], why: 'one garden' }))).toContain('is stopped');
    facts.zeus = stopped(73);
    expect(await topics.joinTopics('nora', mine, { from: [left], why: 'one garden' })).toMatchObject({
      joined: [left],
    });
    expect(await topics.unjoinTopic('nora', left)).toMatchObject({ undone: true });
  });

  test('its open item is joined into one of the living lead: it stays open, both name each other', async () => {
    const [theirs, mine] = [await itemOf('zeus', await topicOf('zeus')), await itemOf('nora', await topicOf('nora'))];
    facts.zeus = stopped(71);
    expect(await refusal(topics.joinItems('nora', mine, { from: [theirs], why: 'one garden' }))).toContain(
      'is stopped',
    );
    facts.zeus = stopped(73);
    await topics.joinItems('nora', mine, { from: [theirs], why: 'one garden' });
    expect(await stateOf(theirs)).toBe('open');
    expect(await stateOf(mine)).toBe('open');
  });

  test('its unanswered question is not closed by a join that says both ask the same; it, a ferret above it and the owner may', async () => {
    const left = await topicOf('zeus');
    const noras = await topicOf('nora');
    const mine = await itemOf('nora', noras);
    const joinSame = async (by: string, from: AskId) =>
      await topics.joinItems(by, mine, { from: [from], why: 'the same question', same: true });
    const question = await itemOf('zeus', left);
    facts.zeus = stopped(1_000);
    const answer = await joinSame('nora', question);
    expect(answer.joined).toEqual([]);
    expect(JSON.stringify(answer)).toContain('is not answered yet and Name-zeus can be started again: it stays open');
    expect(JSON.stringify(answer)).not.toContain('--same');
    expect(await stateOf(question)).toBe('open');
    expect((await rig.store().ask(Number(question.slice(1))))?.waiting).toBe('owner');
    // It went along to the topic of the other, and keeps that one open now.
    expect(await topics.closeTopic('nora', left, 'nothing stands on it')).toEqual({ closed: true });
    expect(await refusal(topics.closeTopic('nora', noras, 'x'))).toContain('holds an open question of Name-zeus');
    // The owner says it themselves: closed as ever.
    expect(await joinSame('host', question)).toMatchObject({ joined: [question] });
    // A ferret above it, for its helper.
    facts.pip = living({ parent: 'nora' });
    const below = await itemOf('pip', await topicOf('pip'));
    facts.pip = stopped(1, { parent: 'nora' });
    expect(await joinSame('nora', below)).toMatchObject({ joined: [below] });
  });

  test('deleting stays for one that ended for good', async () => {
    const left = await topicOf('zeus');
    facts.zeus = stopped(1_000);
    expect(await refusal(topics.deleteTopic('nora', left, 'x'))).toContain(
      'who is stopped and can be started again: only the owner deletes it',
    );
    expect(await stateOf(left)).toBe('open');
    facts.zeus = { ended: true, project: 'garden' };
    expect(await topics.deleteTopic('nora', left, 'x')).toEqual({ deleted: true });
  });

  test('another project, no project, Unfiled, a moment nobody can read and one that has not come yet: refused', async () => {
    const left = await topicOf('zeus');
    const cases = [
      [stopped(73, { project: 'orchard' }), 'who is stopped, in another project'],
      [{ ended: false, stoppedAt: stopped(73).stoppedAt as string }, 'who is stopped, outside any project'],
      [stopped(73, { project: 'unfiled' }), 'who is stopped, outside any project'],
      [stopped(0, { stoppedAt: 'long ago' }), 'who is stopped: ask the owner'],
      [stopped(-73), 'who is stopped: ask the owner'],
    ] as const;
    for (const [zeus, words] of cases) {
      facts.zeus = zeus;
      const said = await refusal(topics.closeTopic('nora', left, 'x'));
      expect(said).toContain(words);
      expect(said).not.toContain('write to');
    }
    expect(await stateOf(left)).toBe('open');
  });
});

describe('the ferrets above it', () => {
  test('the nearest that lives is asked, over one that stopped or ended too; one that cannot be read lives', async () => {
    const left = await topicOf('pip');
    facts.pip = stopped(73, { parent: 'hera' });
    for (const hera of [
      stopped(1, { parent: 'zeus' }),
      stopped(73, { parent: 'zeus' }),
      { ended: true, parent: 'zeus' },
    ]) {
      facts.hera = hera;
      facts.zeus = living();
      expect(await refusal(topics.closeTopic('nora', left, 'x'))).toContain('ask Name-zeus, who is above it');
      delete facts.zeus;
      expect(await refusal(topics.closeTopic('nora', left, 'x'))).toContain('ask Name-zeus, who is above it');
    }
  });

  test('one that stopped a short while ago keeps what is below it; with all of them gone it is free, and a loop never is', async () => {
    const left = await topicOf('pip');
    facts.pip = stopped(73, { parent: 'hera' });
    facts.hera = stopped(1);
    const said = await refusal(topics.closeTopic('nora', left, 'x'));
    expect(said).toContain('ask the owner');
    expect(said).not.toContain('Name-hera');
    facts.hera = stopped(73, { parent: 'pip' });
    expect(await refusal(topics.closeTopic('nora', left, 'x'))).toContain('ask the owner');
    facts.hera = stopped(73);
    expect(await topics.closeTopic('nora', left, 'x')).toEqual({ closed: true });
  });
});

describe('an open question of a ferret that stopped, whoever leads the topic', () => {
  test('its own question keeps its own topic open, however long it is stopped; joined, the question goes along', async () => {
    const left = await topicOf('zeus');
    const question = await itemOf('zeus', left);
    facts.zeus = stopped(1_000);
    const said = await refusal(topics.closeTopic('nora', left, 'x'));
    expect(said).toContain(`holds an open question of Name-zeus, who is stopped (^${question})`);
    expect(said).toContain('the owner answers it first, or join the topic into another');
    expect(await stateOf(question)).toBe('open');
    const mine = await topicOf('nora');
    expect(await topics.joinTopics('nora', mine, { from: [left], why: 'one garden' })).toMatchObject({
      joined: [left],
      open: 1,
    });
    // On the topic of the living lead it is still another ferret's question.
    expect(await refusal(topics.closeTopic('nora', mine, 'x'))).toContain('who is stopped');
    facts.zeus = stopped(1_000, { parent: 'hera' });
    facts.hera = living();
    expect(await refusal(topics.closeTopic('nora', mine, 'x'))).toContain('ask Name-hera, who is above it');
    expect(await stateOf(question)).toBe('open');
  });
});

describe('an item the owner answered and its ferret wrote the result of', () => {
  /** `ack`: its ferret wants the result pressed. */
  const finished = async (by: string, on: AskId, ack = false): Promise<AskId> => {
    const id = await itemOf(by, on);
    const { etag } = (await topics.readAgenda(id, { existing: false })) as { readonly etag: string };
    const body = JSON.stringify({ etag, reply: { type: 'choice', choice: 'beans' } });
    const path = `/v1/agendas/${id}/answer`;
    const call = routeDispatcher(topicRoutes(topics, undefined, false));
    const sent = await call({ method: 'POST', path, headers: human as never, body });
    expect(sent.status).toBe(200);
    expect(await stateOf(id)).toBe('answered');
    await topics.finishAgenda(id, 'The beans are bought.', meta(by), ack);
    // It sleeps: an open row for ever, which asks nothing of anybody.
    const waiting = ack ? 'owner' : 'ferret';
    expect(await rig.store().ask(Number(id.slice(1)))).toMatchObject({ state: 'open', waiting });
    return id;
  };

  test.each([
    ['ended', () => ({ ended: true, project: 'garden' })],
    ['stopped for 73 hours', () => stopped(73)],
  ])('keeps no topic open: its ferret %s; an unanswered one beside it does, by its own number', async (_how, stands) => {
    const left = await topicOf('zeus');
    await finished('zeus', left);
    facts.zeus = stands();
    expect(await topics.closeTopic('nora', left, 'all of it is done')).toEqual({ closed: true });

    facts.zeus = living();
    const other = await topicOf('zeus');
    await finished('zeus', other);
    const question = await itemOf('zeus', other);
    facts.zeus = stands();
    expect(await refusal(topics.closeTopic('nora', other, 'x'))).toContain(`(^${question}): the owner answers it first`);

    facts.zeus = living();
    const third = await topicOf('zeus');
    const pressed = await finished('zeus', third, true);
    facts.zeus = stands();
    expect(await refusal(topics.closeTopic('nora', third, 'x'))).toContain(`(^${pressed}): the owner answers it first`);
  });

  test('keeps no topic open for a lead whose topic holds one of a living ferret either', async () => {
    const mine = await topicOf('nora');
    facts.zeus = living();
    const done = await finished('zeus', await topicOf('zeus'));
    await rig.store().commit({
      request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [
        {
          sql: 'UPDATE ask_objects SET topic_id = ? WHERE ask_id = ?',
          params: [Number(mine.slice(1)), Number(done.slice(1))],
        },
      ],
      changes: [],
    });
    expect(await topics.closeTopic('nora', mine, 'all of it is done')).toEqual({ closed: true });
  });
});

test('an item the owner asked something back on keeps its topic, and the refusal sends nobody to answer it', async () => {
  const left = await topicOf('zeus');
  const question = await itemOf('zeus', left);
  await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql: "UPDATE asks SET waiting = 'ferret' WHERE id = ?", params: [Number(question.slice(1))] }],
    changes: [],
  });
  facts.zeus = stopped(73);
  const said = await refusal(topics.closeTopic('nora', left, 'x'));
  expect(said).toContain(`holds ^${question}, where the owner asked something back and Name-zeus, who is stopped, has not`);
  expect(said).toContain(`fy topic merge T${left.slice(1)} --into`);
  expect(said).not.toContain('answers it first');
});

test('a question that an Undo opened again after its ferret had ended for good keeps its topic open too', async () => {
  const left = await topicOf('zeus');
  const [question, mine] = [await itemOf('zeus', left), await itemOf('nora', await topicOf('nora'))];
  facts.zeus = { ended: true, project: 'garden' };
  const same = async () =>
    await topics.joinItems('nora', mine, { from: [question], why: 'the same question', same: true });
  expect(await same()).toMatchObject({ joined: [question] });
  expect(await stateOf(question)).not.toBe('open');
  expect(await topics.unjoinItem('nora', question)).toMatchObject({ undone: true });
  expect(await stateOf(question)).toBe('open');
  for (const act of [topics.closeTopic, topics.deleteTopic])
    expect(await refusal(act.call(topics, 'nora', left, 'x'))).toContain(
      `Name-zeus, who has ended (^${question}): the owner answers it first, or join the topic into another, the question goes along: fy topic merge T${left.slice(1)} --into`,
    );
  expect(await stateOf(left)).toBe('open');
  // The way out it names: the topic is joined into another, the question goes along and waits for the owner still.
  const listed = async () =>
    (await rig.service().find('host', { in: 'me', state: ['open'], limit: 100 })).rows.map(row => String(row.id));
  const noras = await topicOf('nora');
  expect(await topics.joinTopics('nora', noras, { from: [left], why: 'one garden' })).toMatchObject({
    joined: [left],
    open: 1,
  });
  expect(await listed()).toContain(question);
  expect(await topics.unjoinTopic('nora', left)).toMatchObject({ undone: true });
  // Joined again and the topic closed: an Undo now opens the question on a closed topic, and it waits for the owner all the same.
  await same();
  expect(await topics.closeTopic('nora', left, 'nothing stands on it')).toEqual({ closed: true });
  expect(await topics.unjoinItem('nora', question)).toMatchObject({ undone: true });
  expect(await listed()).toContain(question);
});

test('a topic that looks like one of a stopped ferret: the words say so, and never to write to it', async () => {
  const title = `Bench ${sign()} ${sign()}`;
  const make = async (by: string) =>
    await topics.createTopic('asks', { topic: { title, premise: title, tabs: [] } }, meta(by));
  facts.zeus = living();
  await make('zeus');
  facts.zeus = stopped(1);
  const said = await refusal(make('nora'));
  expect(said).toContain("it is zeus's, who is stopped");
  expect(said).not.toContain('fy send');
});
