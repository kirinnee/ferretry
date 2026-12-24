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
import {
  CardCreateRequestSchema,
  type TaskId,
  type TriageRecord,
  requiredSections,
  triageDepth,
} from '../../../contract/index.ts';
import { AnswerFeed, type FeedOutcome } from '../../../daemon/adapters/answer-feed.ts';
import { entryOfKey } from '../../../daemon/adapters/asks.ts';
import { actorOf } from '../../../daemon/lib/board/service.ts';
import { startAuthorityRefusal } from '../../../daemon/lib/work/start-authority.ts';
import { specWiring } from '../../../daemon/spec-wiring.ts';
import { boardTask, PROJECT } from '../../support/board.ts';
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
      // The board's own rule for who a caller is recorded as, so an owner via a limited device keeps its mark in the history.
      actorOf: async (caller: never) => (await actorOf(caller, world.ports.names)) as never,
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
  const reply = async (
    agenda: string,
    choice: string,
    text?: string,
    requestId = crypto.randomUUID(),
    who: { readonly by: string; readonly mayStartFerrets?: boolean } = { by: 'host' },
  ) => {
    const read = await topics.readAgenda(agenda as never, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    await topics.answerAgenda(
      'asks',
      agenda as never,
      { etag: read.etag, reply: { type: 'choice', choice, ...(text === undefined ? {} : { text }) } },
      { requestId, ...who },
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

describe('how the owner’s answer to a spec reads in the topic Log (review 4042 r1)', () => {
  /** What the topic's summary says of one agenda, read through the real Asks. */
  const summaryOf = async (topic: string, agenda: string) =>
    (await topics.readTopic(topic as never, { existing: false }))?.agendas.find(each => each.id === agenda);

  const answered = async (task: TaskId, choice: string, text?: string) => {
    const { made, world, wiring, drain, reply, agendaOf } = await rigged([{ id: task, askedBy: 'person' }]);
    await wiring.service.write(task, { markdown: spec() }, OWNER);
    const agenda = await agendaOf(`board.spec:${task}:v1`);
    await reply(agenda, choice, text);
    const recorded = await summaryOf(made.id, agenda);
    // The owner's answer is recorded, with its closing time, BEFORE the board hears of it: the feed only adds what came of it.
    expect(recorded).toMatchObject({ state: 'answered' });
    expect(recorded?.closeReason).toBeUndefined();
    await drain();
    const read = await topics.readAgenda(agenda as never, { existing: false });
    return { made, world, agenda, recorded, now: await summaryOf(made.id, agenda), read };
  };

  test('Approve on the agenda: the row reads approved, the answer and the time it ended stay', async () => {
    const { world, recorded, now, read } = await answered(id(31), 'approve');
    expect(world.store.cards.get(id(31))?.work?.stage).toBe('work');
    expect(now).toMatchObject({ state: 'answered', closeReason: 'approved', closedAt: recorded?.closedAt });
    expect(read?.closedAs).toBe('answered');
  });

  test('Change: the row says changes were asked, not "answered"; the note and the answer stay', async () => {
    const { world, recorded, now, read } = await answered(id(32), 'change', 'make it smaller');
    expect(world.store.cards.get(id(32))?.work?.stage).toBe('spec');
    expect(now).toMatchObject({ state: 'answered', closeReason: 'changes-asked', closedAt: recorded?.closedAt });
    expect(read?.closedAs).toBe('answered');
  });

  test('Not now: the row says not now, not "answered"; the task is parked', async () => {
    const { world, recorded, now } = await answered(id(33), 'not-now');
    expect(world.store.cards.get(id(33))?.work?.stage).toBe('parked');
    expect(now).toMatchObject({ state: 'answered', closeReason: 'not-now', closedAt: recorded?.closedAt });
  });

  test('the board hearing the same answer again changes nothing: the first outcome stands', async () => {
    const { made, wiring, drain, reply, agendaOf } = await rigged([{ id: id(34), askedBy: 'person' }]);
    await wiring.service.write(id(34), { markdown: spec() }, OWNER);
    const agenda = await agendaOf('board.spec:F34:v1');
    await reply(agenda, 'change');
    await drain();
    for (const row of (await boardView().answers({})).rows)
      await wiring.apply(entryOfKey(row.raiseKey ?? ''), row as never, true);
    expect((await summaryOf(made.id, agenda))?.closeReason).toBe('changes-asked');
  });
});

describe('a task made the normal way reaches the owner’s approval in the real Asks inbox (r6)', () => {
  test('create as the owner, triage, write a make spec: the yes is on the project’s standing topic; Approve approves it; nothing is hand-written', async () => {
    const world = workWorld([]);
    const view = boardView();
    const wiring = specWiring({
      ports: {
        store: world.store,
        clock: world.ports.clock,
        names: world.ports.names,
        machineId: world.ports.machineId,
        serial: world.ports.serial,
        valid: (task: never) => task,
        actorOf: async () => ({ kind: 'owner' }) as never,
      } as never,
      host: world.board,
      asks: view,
      projectName: async () => 'Ferretry',
    });
    let log = { format: 1 as const, cursor: null as string | null, answered: {}, retrying: null };
    const feed = new AnswerFeed(
      view,
      {
        read: async () => log,
        write: async value => {
          log = value as typeof log;
        },
      },
      async answer => {
        const outcome = await wiring.apply(entryOfKey(answer.raiseKey ?? ''), answer as never, true);
        return outcome === undefined || outcome === 'applied'
          ? 'applied'
          : outcome.kind === 'gone'
            ? 'gone'
            : { refused: outcome.refused, retry: outcome.kind === 'transient' };
      },
      async () => undefined,
      { warn: () => undefined },
      () => Date.now(),
    );
    view.registerSource({
      apply: async (answer: ApplyingAnswer) => {
        const outcome = await wiring.apply(entryOfKey(answer.raiseKey ?? ''), answer, false);
        return outcome === undefined || outcome === 'applied' ? 'applied' : { refused: outcome.refused };
      },
    });

    // The Asks rig is shared by the file and the earlier tests raised under F1 to F6: this journey's tasks start after them.
    for (let n = 0; n < 100; n += 1) await world.board.reserve('feature');
    // The normal way: no row is written by hand.
    const created = await world.board.create(
      CardCreateRequestSchema.parse({
        kind: 'feature',
        title: 'Badge colour',
        ask: { text: 'make the badge a clearer colour', source: 'owner' },
        assignee: 'lead',
        projectId: PROJECT,
      }),
      OWNER,
    );
    const task = created.card.id as TaskId;
    await world.work.triage(task, { triage: record }, OWNER);
    await world.work.move(task, { stage: 'spec', reason: 'it is clear' }, OWNER);
    const written = await wiring.service.write(task, { markdown: spec() }, OWNER);
    expect(written.approval.state).toBe('waiting-owner');

    // The task now stands on the project's ONE standing topic, and the owner's yes is an agenda there, linked to the task.
    const topic = world.store.cards.get(task)?.work?.topic;
    expect(topic?.ferret).toBe('board');
    const read = await topics.readTopic(topic?.id as never, { existing: false });
    expect(read?.state).toBe('open');
    const keys = await Promise.all(
      (read?.agendas ?? []).map(async each => (await rig.service().show(each.id))?.raiseKey),
    );
    expect(keys).toContain(`board.spec:${task}:v1`);
    const approval = (read?.agendas ?? [])[keys.indexOf(`board.spec:${task}:v1`)];
    expect((await topics.readAgenda(approval?.id as never, { existing: false }))?.agenda.links.tasks).toEqual([task]);

    // A second task of the same project reuses the SAME topic (never one per task).
    const second = (
      await world.board.create(
        CardCreateRequestSchema.parse({
          kind: 'feature',
          title: 'Badge size',
          ask: { text: 'resize it', source: 'owner' },
          assignee: 'lead',
          projectId: PROJECT,
        }),
        OWNER,
      )
    ).card.id as TaskId;
    await world.work.triage(second, { triage: record }, OWNER);
    await world.work.move(second, { stage: 'spec', reason: 'it is clear' }, OWNER);
    await wiring.service.write(second, { markdown: spec() }, OWNER);
    expect(world.store.cards.get(second)?.work?.topic).toEqual(topic);

    // Approve, as the app sends it: the spec is approved and the task goes on.
    const read2 = await topics.readAgenda(approval?.id as never, { existing: false });
    await topics.answerAgenda(
      'asks',
      approval?.id as never,
      { etag: read2?.etag as never, reply: { type: 'choice', choice: 'approve' } },
      { requestId: crypto.randomUUID(), by: 'host' },
    );
    await feed.drain();
    const approved = world.store.cards.get(task);
    expect(approved?.work?.spec?.approved).toMatchObject({ via: 'owner' });
    expect(approved?.work?.stage).toBe('work');
  });
});

/** The open agendas of the topic that are about a task, with those tasks: the spec-gate rows of its Decisions tab (the topic's own word is about none). */
const openRows = async (topic: string) => {
  const read = await topics.readTopic(topic as never, { existing: false });
  const rows = await Promise.all(
    (read?.agendas ?? [])
      .filter(each => each.state === 'open')
      .map(async each => ({
        id: each.id,
        tasks: (await topics.readAgenda(each.id, { existing: false }))?.agenda.links.tasks ?? [],
      })),
  );
  return rows.filter(row => row.tasks.length > 0);
};

/**
 * THE APPROVE ON THE TOPIC PAGE'S DECISIONS ROW (Work E16): the row's panel reads `GET .../spec` (`approvalState`) and presses
 * `POST .../spec/approve` (`approve`); the topic then reads again. Across the real board and the real Asks: a waiting spec reads
 * `waiting-owner` + `canApprove` with its version and has an open agenda linked to the task (the row); the press moves the task, writes
 * `spec-approved` into its history (what the Log shows) and closes that agenda (the row leaves); a press for a replaced version is refused
 * in the daemon's words and moves nothing; a second press writes no second approval.
 */
describe('Approve in place, over the real board and the real Asks', () => {
  test('a waiting spec shows its version and a yes; the press moves the task, writes the approval and closes the row', async () => {
    const { made, world, wiring } = await rigged([{ id: id(21), askedBy: 'person' }]);
    await wiring.service.write(id(21), { markdown: spec() }, OWNER);

    const waiting = await wiring.service.approvalState(id(21), OWNER);
    expect(waiting).toMatchObject({ state: 'waiting-owner', canApprove: true, version: 1 });
    expect(await openRows(made.id)).toHaveLength(1);
    expect((await openRows(made.id))[0]?.tasks).toEqual(['F21']);
    // The daemon names THE agenda that is this version's yes: the one row the control may be drawn on.
    expect(waiting.agenda).toBe((await openRows(made.id))[0]?.id);

    const done = await wiring.service.approve(id(21), { version: waiting.version as number }, OWNER);
    expect(done.approval).toMatchObject({ state: 'approved' });

    const task = world.store.cards.get(id(21));
    expect(task?.work?.stage).toBe('work');
    expect(task?.history.filter(event => event.type === 'spec-approved')).toHaveLength(1);
    // The row leaves: the agenda the spec raised is no longer open on the topic.
    expect(await openRows(made.id)).toEqual([]);
    // The topic's Log words how it ended: approved (Asks keeps it in the dismissed state; the reason is what the Log reads).
    const ended = (await topics.readTopic(made.id as never, { existing: false }))?.agendas.find(
      each => each.id === waiting.agenda,
    );
    expect(ended).toMatchObject({ state: 'dismissed', closeReason: 'approved' });
    expect(await wiring.service.approvalState(id(21), OWNER)).toMatchObject({ state: 'approved', canApprove: false });
  });

  test('a press for a version the lead has replaced is refused in words, moves nothing, and the new version reads', async () => {
    const { made, world, wiring } = await rigged([{ id: id(22), askedBy: 'person' }]);
    await wiring.service.write(id(22), { markdown: spec() }, OWNER);
    const first = (await wiring.service.approvalState(id(22), OWNER)).version as number;
    await wiring.service.write(id(22), { markdown: spec() }, OWNER);

    const refusal = await wiring.service.approve(id(22), { version: first }, OWNER).then(
      () => undefined,
      (error: unknown) => (error as Error).message,
    );
    expect(refusal).toContain(`holds spec version ${String(first + 1)}, not ${String(first)}`);
    expect(world.store.cards.get(id(22))?.work?.stage).toBe('spec');
    expect(await wiring.service.approvalState(id(22), OWNER)).toMatchObject({
      state: 'waiting-owner',
      version: first + 1,
    });
    // Only the new version's question stands, and it is the agenda the state names now (not the first version's).
    const rows = await openRows(made.id);
    const replaced = (await topics.readTopic(made.id as never, { existing: false }))?.agendas.filter(
      each => each.state !== 'open',
    );
    expect(replaced?.map(each => each.closeReason)).toEqual(['superseded']);
    expect(rows).toHaveLength(1);
    expect((await wiring.service.approvalState(id(22), OWNER)).agenda).toBe(rows[0]?.id);
  });

  test('a second press of an approved spec is refused in words and writes no second approval', async () => {
    const { world, wiring } = await rigged([{ id: id(23), askedBy: 'person' }]);
    await wiring.service.write(id(23), { markdown: spec() }, OWNER);
    await wiring.service.approve(id(23), { version: 1 }, OWNER);
    const refusal = await wiring.service.approve(id(23), { version: 1 }, OWNER).then(
      () => undefined,
      (error: unknown) => (error as Error).message,
    );
    expect(refusal).toContain('has no spec waiting for a yes');
    expect(world.store.cards.get(id(23))?.history.filter(event => event.type === 'spec-approved')).toHaveLength(1);
  });
});

// Its own Asks database: a ferret may hold only so many open asks, and every other case here reads the whole answers feed from the start.
describe('a yes from a device: the plan is approved, and the start follows only when the device may start ferrets', () => {
  const outer = {
    rig: undefined as unknown as AsksRig,
    topics: undefined as unknown as TopicsService,
    fields: undefined as unknown as TopicFieldsService,
  };
  beforeAll(async () => {
    Object.assign(outer, { rig, topics, fields });
    rig = await asksRig();
    const deps = { store: rig.store(), asks: rig.service(), clock: { now: () => NOW }, publish: { changed: () => {} } };
    topics = new TopicsService({ ...deps, activity: () => 'unavailable' });
    fields = new TopicFieldsService({ ...deps, topics });
  });
  afterAll(async () => {
    await rig.dispose();
    ({ rig, topics, fields } = outer);
  });

  const cases = [
    { name: 'the host', who: { by: 'host' }, starts: true },
    { name: 'a device that holds fleet.configure', who: { by: 'device:phone', mayStartFerrets: true }, starts: true },
    { name: 'a --limited device (fleet.use only)', who: { by: 'device:phone', mayStartFerrets: false }, starts: false },
    {
      name: 'a device whose right was not known (an answer from before the mark)',
      who: { by: 'device:phone' },
      starts: false,
    },
  ] as const;
  for (const [index, each] of cases.entries()) {
    test(each.name, async () => {
      const task = id(90 + index);
      const { world, wiring, drain, reply, agendaOf } = await rigged([{ id: task, askedBy: 'person' }]);
      await wiring.service.write(task, { markdown: spec() }, OWNER);
      await reply(await agendaOf(`board.spec:${task}:v1`), 'approve', undefined, undefined, each.who);
      await drain();

      const card = world.store.cards.get(task);
      // The approval is valid either way: the plan is approved and the task moved on.
      expect(card?.work?.stage).toBe('work');
      expect(card?.history.filter(event => event.type === 'spec-approved')).toHaveLength(1);
      const refusal = startAuthorityRefusal(card as never);
      if (each.starts) expect(refusal).toBeUndefined();
      else expect(refusal).toContain('may not start ferrets');
    });
  }
});
