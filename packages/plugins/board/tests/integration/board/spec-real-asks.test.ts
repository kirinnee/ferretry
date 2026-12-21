/**
 * The spec's yes and a topic's word through the REAL Asks (a real `asks.sqlite` on a real worker thread, the real `TopicsService`
 * and `TopicFieldsService`, the real answers feed): no substitute port stands in for Asks here. What the reviewers' probes found
 * (the owner's answer to the topic question could never be saved; a second task on the same unanswered topic could not raise its
 * yes; a replayed answer stranded Approve and wrote Change twice) is proved on the stores themselves.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ApplyingAnswer, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { TopicFieldsService } from '../../../../../core/asks/daemon/lib/topics/fields.ts';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { type TaskId, type TriageRecord, requiredSections, triageDepth } from '../../../contract/index.ts';
import { AnswerFeed, type FeedOutcome } from '../../../daemon/adapters/answer-feed.ts';
import { entryOfKey } from '../../../daemon/adapters/asks.ts';
import { specWiring } from '../../../daemon/spec-wiring.ts';
import { boardTask } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const NOW = '2026-12-19T17:00:00.000Z';
const OWNER = { kind: 'owner' } as const;
/** Raise keys are the machine's, so every test has tasks of its own. */
const id = (n: number) => `F${String(n)}` as TaskId;

let rig: AsksRig;
let topics: TopicsService;
let fields: TopicFieldsService;

beforeAll(async () => {
  rig = await asksRig();
  const deps = {
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: { changed: () => {} },
  };
  topics = new TopicsService({ ...deps, activity: () => 'unavailable' });
  fields = new TopicFieldsService({ ...deps, topics });
});
afterAll(async () => await rig.dispose());

const meta = () => ({ requestId: crypto.randomUUID() });
const CLICK_1 = '11111111-1111-4111-8111-111111111111' as const;
const CLICK_2 = '22222222-2222-4222-8222-222222222222' as const;
const record: TriageRecord = triage();
const spec = (): string =>
  [
    '# Spec',
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- as it was [rule]' : 'said',
      '',
    ]),
  ].join('\n');

/** The board's own view of Asks, composed the way the daemon composes it (`core/asks/daemon/index.ts`). */
const boardView = (): AsksApiV2 => {
  const view = rig.service().view('board');
  const extra: Partial<AsksApiV2> = {
    raiseAgenda: (agenda, requestMeta) => topics.raiseAgenda('board', agenda, requestMeta),
    standingTopic: input => topics.standingTopic('board', input),
    topicFields: topic => fields.topicFields(topic),
    setTopicAutonomy: (topic, autonomy, proof, requestMeta) =>
      fields.setTopicAutonomy('board', topic, autonomy, proof, requestMeta),
  };
  return new Proxy(view, {
    get: (target, property) => {
      if (property in extra) return (extra as Record<string | symbol, unknown>)[property];
      const member = Reflect.get(target, property) as unknown;
      return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
    },
  });
};

/** A topic the owner made, tasks standing at spec on it, the board's wiring over them, and its hook and feed registered with Asks. */
const rigged = async (tasks: readonly { id: TaskId; askedBy: 'person' | 'agent' }[]) => {
  const made = await topics.createTopic(
    'asks',
    { topic: { title: 'Badges', premise: 'Badges.', tabs: [] } },
    {
      ...meta(),
      by: 'host',
    },
  );
  const topic = { ferret: 'lead', id: made.id };
  const world = workWorld(
    tasks.map(task =>
      boardTask({
        id: task.id,
        askedBy: task.askedBy,
        title: `Task ${task.id}`,
        work: { kind: 'make', stage: 'spec', triage: record, topic },
      }),
    ),
  );
  const view = boardView();
  const wiring = specWiring({
    ports: {
      store: world.store,
      projects: world.ports.projects,
      clock: world.ports.clock,
      names: world.ports.names,
      machineId: world.ports.machineId,
      serial: world.ports.serial,
      valid: (task: never) => task,
      actorOf: async () => ({ kind: 'owner' }) as never,
    } as never,
    host: world.board,
    asks: view,
  });
  const applied = (outcome: Awaited<ReturnType<typeof wiring.apply>>): FeedOutcome =>
    outcome === undefined || outcome === 'applied'
      ? 'applied'
      : outcome.kind === 'gone'
        ? 'gone'
        : { refused: outcome.refused, retry: outcome.kind === 'transient' };
  // The hook Asks calls BEFORE it records an answer: it checks, and writes nothing.
  const hooked: unknown[] = [];
  view.registerSource({
    apply: async (answer: ApplyingAnswer) => {
      const outcome = await wiring.apply(entryOfKey(answer.raiseKey ?? ''), answer, false);
      hooked.push(outcome);
      return outcome === undefined || outcome === 'applied' ? 'applied' : { refused: outcome.refused };
    },
  });
  // The committed feed: the same answers, read after Asks recorded them, from a durable cursor.
  let log = { format: 1 as const, cursor: null as string | null, answered: {}, retrying: null };
  const feed = new AnswerFeed(
    view,
    {
      read: async () => log,
      write: async value => {
        log = value as typeof log;
      },
    },
    async answer => applied(await wiring.apply(entryOfKey(answer.raiseKey ?? ''), answer as never, true)),
    async () => undefined,
    { warn: message => void hooked.push(message) },
    () => Date.now(),
  );
  const drain = async (): Promise<number> => await feed.drain();
  /** The owner's reply to an agenda, as the app sends it: by the etag it read, and once per request id. */
  const reply = async (agenda: string, choice: string, text?: string, requestId = crypto.randomUUID()) => {
    const read = await topics.readAgenda(agenda as never, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    await topics.answerAgenda(
      'asks',
      agenda as never,
      { etag: read.etag, reply: { type: 'choice', choice, ...(text === undefined ? {} : { text }) } },
      { requestId, by: 'host' },
    );
  };
  const agendas = async () => {
    const read = await topics.readTopic(made.id, { existing: false });
    return await Promise.all(
      (read?.agendas ?? []).map(async each => {
        const full = await topics.readAgenda(each.id, { existing: false });
        return { id: each.id, key: (await rig.service().show(each.id))?.raiseKey, links: full?.agenda.links.tasks };
      }),
    );
  };
  const agendaOf = async (key: string): Promise<string> => {
    const found = (await agendas()).find(each => each.key === key);
    if (found === undefined) throw new Error(`no agenda ${key}`);
    return found.id;
  };
  return { made, world, wiring, hooked, drain, reply, agendas, agendaOf };
};

describe('the topic’s word, through real Asks', () => {
  test('answering the autonomy agenda sets the topic’s word, and an agent spec on that topic then runs on with no ask', async () => {
    const { made, world, wiring, hooked, drain, reply, agendas, agendaOf } = await rigged([
      { id: id(1), askedBy: 'agent' },
      { id: id(2), askedBy: 'agent' },
    ]);

    // Two tasks on one UNANSWERED topic: each comes to the owner (the topic asks every time), and the topic's question is asked ONCE.
    await wiring.service.write(id(1), { markdown: spec() }, OWNER);
    await wiring.service.write(id(2), { markdown: spec() }, OWNER);
    const raised = await agendas();
    expect(raised.map(each => each.key).sort()).toEqual(
      [`board.autonomy:${made.id}`, 'board.spec:F1:v1', 'board.spec:F2:v1'].sort(),
    );
    expect(raised.find(each => each.key === 'board.spec:F1:v1')?.links).toEqual(['F1']);
    expect(raised.find(each => each.key === 'board.spec:F2:v1')?.links).toEqual(['F2']);
    expect(raised.find(each => each.key === `board.autonomy:${made.id}`)?.links).toEqual([]);
    expect((await fields.topicFields(made.id))?.autonomy).toBeUndefined();

    await reply(await agendaOf(`board.autonomy:${made.id}`), 'own');

    // Asks accepted the answer: the hook checked it and wrote nothing.
    expect(hooked).toEqual(['applied']);
    expect((await fields.topicFields(made.id))?.autonomy).toBeUndefined();
    // The committed answer is what writes the topic's word, with the answer as its proof.
    expect(await drain()).toBe(1);
    expect((await fields.topicFields(made.id))?.autonomy).toBe('own');
    expect(await drain()).toBe(0);

    // An agent's spec on that topic now runs on: approved, moved to work, no yes asked.
    world.store.cards.set(
      id(3),
      boardTask({
        id: id(3),
        askedBy: 'agent',
        work: { kind: 'make', stage: 'spec', triage: record, topic: { ferret: 'lead', id: made.id } },
      }),
    );
    const answer = await wiring.service.write(id(3), { markdown: spec() }, OWNER);
    expect(answer.approval).toMatchObject({ state: 'approved', approver: 'none' });
    expect(world.store.cards.get(id(3))?.work?.stage).toBe('work');
    expect((await agendas()).some(each => each.key === 'board.spec:F3:v1')).toBe(false);
  });

  test('the answer is recorded even though the board writes the word only afterwards: the probe that was refused', async () => {
    const { made, wiring, reply, agendaOf, drain } = await rigged([{ id: id(4), askedBy: 'agent' }]);
    await wiring.service.write(id(4), { markdown: spec() }, OWNER);

    // Before the fix the board called `setTopicAutonomy` from inside its apply hook, found no recorded answer and refused the owner.
    const failure = await reply(await agendaOf(`board.autonomy:${made.id}`), 'ask').then(
      () => undefined,
      (error: unknown) => String(error),
    );
    expect(failure).toBeUndefined();
    await drain();

    expect((await fields.topicFields(made.id))?.autonomy).toBe('ask');
  });
});

describe('a spec’s yes, through real Asks', () => {
  test('the owner’s Approve, delivered twice, is ONE approval; his Change, delivered twice, is ONE note', async () => {
    const { world, wiring, drain, reply, agendaOf } = await rigged([
      { id: id(5), askedBy: 'person' },
      { id: id(6), askedBy: 'person' },
    ]);
    await wiring.service.write(id(5), { markdown: spec() }, OWNER);
    await wiring.service.write(id(6), { markdown: spec() }, OWNER);
    // The yes is awaited as a decision block on the card, written with the spec.
    expect(world.store.cards.get(id(5))?.worldBlocks?.map(block => block.kind)).toEqual(['decision']);

    const approve = await agendaOf('board.spec:F5:v1');
    await reply(approve, 'approve', undefined, CLICK_1);
    // The app's own retry of the same click: the same request id, the same answer.
    await reply(approve, 'approve', undefined, CLICK_1).catch(() => undefined);
    await drain();
    // The answers feed is read from a cursor again (a crash before it moved), and the wake-up replays: the same answer id.
    const all = (await boardView().answers({})).rows;
    for (const row of all) await wiring.apply(entryOfKey(row.raiseKey ?? ''), row as never, true);
    await drain();

    const approved = world.store.cards.get(id(5));
    expect(approved?.work?.stage).toBe('work');
    expect(approved?.history.filter(event => event.type === 'spec-approved')).toHaveLength(1);
    expect(approved?.worldBlocks?.every(block => block.freedAt !== undefined)).toBe(true);

    await reply(await agendaOf('board.spec:F6:v1'), 'change', 'make it smaller', CLICK_2);
    await drain();
    const again = (await boardView().answers({})).rows;
    for (const row of again) await wiring.apply(entryOfKey(row.raiseKey ?? ''), row as never, true);

    const changed = world.store.cards.get(id(6));
    expect(changed?.work?.stage).toBe('spec');
    expect(changed?.history.filter(event => event.type === 'note')).toHaveLength(1);
    expect(JSON.stringify(changed?.history.filter(event => event.type === 'note'))).toContain('make it smaller');
  });

  test('a yes to a version the lead has since replaced moves nothing', async () => {
    const { world, wiring, drain, reply, agendaOf } = await rigged([{ id: id(7), askedBy: 'person' }]);
    await wiring.service.write(id(7), { markdown: spec() }, OWNER);
    const first = await agendaOf('board.spec:F7:v1');
    await reply(first, 'approve');
    // The lead wrote version 2 before the board read the owner's answer.
    await wiring.service.write(id(7), { markdown: spec() }, OWNER);

    await drain();

    expect(world.store.cards.get(id(7))?.work?.stage).toBe('spec');
    expect(world.store.cards.get(id(7))?.work?.spec).toMatchObject({ version: 2 });
    expect(world.store.cards.get(id(7))?.work?.spec?.approved).toBeUndefined();
  });
});

describe('a task made the normal way reaches the owner’s approval in the real Asks inbox (r6)', () => {});
