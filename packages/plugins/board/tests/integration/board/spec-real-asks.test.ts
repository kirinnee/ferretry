/**
 * The spec's yes and a topic's word through the REAL Asks (a real `asks.sqlite` on a real worker thread, the real `TopicsService`
 * and `TopicFieldsService`, the real answers feed): no substitute port stands in for Asks here. What the reviewers' probes found
 * (the owner's answer to the topic question could never be saved; a second task on the same unanswered topic could not raise its
 * yes; a replayed answer stranded Approve and wrote Change twice) is proved on the stores themselves. So are the questions about rounds that
 * did not start: Asks hands back the item it knows for a key, open or closed.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ApplyingAnswer, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { governedDeviceStanding } from '@ferretry/core-gate/contract/testing';
import { topicRoutes } from '../../../../../core/asks/daemon/lib/routes/topic-routes.ts';
import { human, jsonBody, routeDispatcher } from '../../../../../core/asks/tests/unit/daemon/routes/support.ts';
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
import { RoundsAsks } from '../../../daemon/adapters/rounds-asks.ts';
import { actorOf } from '../../../daemon/lib/board/service.ts';
import { NOT_STARTED_BY_ITSELF, startAuthorityRefusal } from '../../../daemon/lib/work/start-authority.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/serial.ts';
import type { LineFacts } from '../../../daemon/lib/work/line-rule.ts';
import { leadLinesWiring } from '../../../daemon/lead-lines-wiring.ts';
import { specWiring } from '../../../daemon/spec-wiring.ts';
import { boardTask, PROJECT } from '../../support/board.ts';
import { workTask, workWorld } from '../../support/work.ts';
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
const boardView = (tellFails?: { left: number }): AsksApiV2 => {
  const view = rig.service().view('board');
  const extra: Partial<AsksApiV2> = {
    // A tell the outbox refuses `tellFails.left` times, then takes: the lead could not be told FOR NOW.
    tell: async (ferret, text, sendId) => {
      if (tellFails !== undefined && tellFails.left > 0) {
        tellFails.left -= 1;
        throw new Error('the outbox is not taking writes');
      }
      return (await view.tell?.(ferret, text, sendId)) ?? 'known';
    },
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
const rigged = async (
  tasks: readonly {
    id: TaskId;
    askedBy: 'person' | 'agent';
    owner?: string;
    assignee?: string;
    waitsOn?: readonly TaskId[];
    done?: boolean;
  }[],
  options: {
    readonly goesOn?: 'board' | 'lead' | 'held';
    readonly tellFails?: { left: number };
    /** How every ferret of these tasks stands; it runs when a test says nothing. */
    ferret?: Extract<LineFacts['lead'], object> | 'running';
    now?: string;
  } = {},
) => {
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
        ...(task.owner === undefined ? {} : { owner: task.owner }),
        ...(task.assignee === undefined ? {} : { assignee: task.assignee }),
        ...(task.waitsOn === undefined
          ? {}
          : { dependsOn: task.waitsOn.map(on => ({ task: { id: on }, until: 'done-after' })) as never }),
        title: `Task ${task.id}`,
        work: { kind: 'make', stage: task.done === true ? 'done' : 'spec', triage: record, topic },
      }),
    ),
  );
  const view = boardView(options.tellFails);
  const notes: { task: string; text: string; requestId: string }[] = [];
  const note = async (task: string, text: string, requestId: string) => void notes.push({ task, text, requestId });
  const state = new Map<unknown, unknown>();
  const stands = () => options.ferret ?? 'running';
  // The real rule, the real waiting lines and their question; only Ferrets and the disk are played.
  const makeLines = () =>
    leadLinesWiring({
      kernel: {
        clock: { now: () => options.now ?? NOW },
        state: {
          read: async (file: unknown) => ({ ok: true, value: state.get(file) }),
          write: async (file: unknown, value: unknown) => void state.set(file, value),
        },
      } as never,
      file: 'held-lines' as never,
      asks: view,
      ferrets: {
        list: async () =>
          stands() === 'running' ? [...world.store.cards.values()].map(task => ({ id: task.owner })) : [],
        get: async () => {
          const now = stands();
          return now === 'running' || now.ended === 'gone' ? undefined : { cause: { kind: now.ended } };
        },
        causes: async () => {
          const now = stands();
          return now === 'running' ? { kind: 'absent' } : now.causes;
        },
      } as never,
      store: world.store,
      machineId: world.ports.machineId as never,
      serial: new KeyedSerial(),
      diagnostics: { warn: message => void warned.push(message) },
      note,
    });
  const warned: string[] = [];
  const lead = makeLines();
  const wiring = specWiring({
    tell: lead.tell,
    lines: lead.lines,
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
    goesOn: () => options.goesOn ?? 'lead',
    note,
  });
  /** As the daemon asks them, one after the other (`answers-wiring.ts`). */
  const answered = async (answer: ApplyingAnswer, committed: boolean) => {
    await lead.heard(answer);
    const entry = entryOfKey(answer.raiseKey ?? '');
    return (await wiring.apply(entry, answer, committed)) ?? (await lead.answer(entry, answer, committed));
  };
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
      const outcome = await answered(answer, false);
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
    async answer => applied(await answered(answer as never, true)),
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
  return { made, world, wiring, hooked, drain, reply, agendas, agendaOf, notes, view, lead, warned, options };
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
      tell: undefined,
      lines: { judge: async () => 'tell' },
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
      else expect(refusal).toStartWith(NOT_STARTED_BY_ITSELF);
    });
  }

  test('Change and Not now from a limited device are the owner\u2019s words too: the note is written, the task is parked, and neither starts anything', async () => {
    const limited = { by: 'device:phone', mayStartFerrets: false } as const;
    const change = await rigged([{ id: id(94), askedBy: 'person' }]);
    await change.wiring.service.write(id(94), { markdown: spec() }, OWNER);
    await change.reply(await change.agendaOf('board.spec:F94:v1'), 'change', 'make it smaller', undefined, limited);
    await change.drain();
    const changed = change.world.store.cards.get(id(94));
    expect(changed?.work?.stage).toBe('spec');
    const notes = changed?.history.filter(event => event.type === 'note') ?? [];
    expect(notes).toHaveLength(1);
    expect(notes[0]?.actor).toEqual({ kind: 'owner', via: 'limited-device' });
    expect(changed?.history.some(event => event.type === 'spec-approved')).toBe(false);

    const later = await rigged([{ id: id(95), askedBy: 'person' }]);
    await later.wiring.service.write(id(95), { markdown: spec() }, OWNER);
    await later.reply(await later.agendaOf('board.spec:F95:v1'), 'not-now', undefined, undefined, limited);
    await later.drain();
    const parked = later.world.store.cards.get(id(95));
    expect(parked?.work?.stage).toBe('parked');
    expect(parked?.history.find(event => event.type === 'staged' && event.to === 'parked')?.actor).toEqual({
      kind: 'owner',
      via: 'limited-device',
    });
    expect(parked?.history.some(event => event.type === 'spec-approved')).toBe(false);
  });
});

/**
 * The yes through the REAL route (`POST /v1/agendas/:id/answer`) to the Board, the whole way: the caller's grants become the mark, the mark is
 * stored, the answers feed hands it to the Board, and the task says whether it starts. Nothing here hands in the mark itself.
 */
describe('a yes through the real route: the plan is approved by each, and only the ones that may start ferrets start it', () => {
  const FULL = FULL_DEVICE_GRANTS;
  const LIMITED = { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } };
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

  const rows = [
    {
      name: 'a full device holding the passkey',
      who: () => governedDeviceStanding('phone', { stepUp: true, grants: FULL }),
      starts: true,
    },
    {
      name: 'a full device WITHOUT the passkey this computer asks for each time: approved, nothing starts',
      who: () => governedDeviceStanding('phone', { stepUp: false, grants: FULL }),
      starts: false,
    },
    {
      name: 'a --limited device without the passkey: approved, nothing starts',
      who: () => governedDeviceStanding('phone', { stepUp: false, grants: LIMITED }),
      starts: false,
    },
    {
      name: 'a --limited device with a passkey: approved, nothing starts',
      who: () => governedDeviceStanding('phone', { stepUp: true, grants: LIMITED }),
      starts: false,
    },
    { name: 'the host\u2019s own key: approved and it may start (the plain rule)', who: () => human, starts: true },
  ] as const;
  for (const [index, row] of rows.entries()) {
    test(row.name, async () => {
      const task = id(80 + index);
      const { world, wiring, drain, agendaOf } = await rigged([{ id: task, askedBy: 'person' }]);
      await wiring.service.write(task, { markdown: spec() }, OWNER);
      const agenda = await agendaOf(`board.spec:${task}:v1`);
      const read = await topics.readAgenda(agenda as never, { existing: false });
      const call = routeDispatcher(topicRoutes(topics, undefined, false));
      const sent = await call({
        method: 'POST',
        path: `/v1/agendas/${agenda}/answer`,
        headers: row.who() as never,
        body: JSON.stringify({ etag: read?.etag, reply: { type: 'choice', choice: 'approve' } }),
      });
      expect([sent.status, sent.status === 200 ? '' : sent.body]).toEqual([200, '']);
      await drain();

      const card = world.store.cards.get(task);
      expect(card?.work?.stage).toBe('work');
      expect(card?.history.filter(event => event.type === 'spec-approved')).toHaveLength(1);
      const refusal = startAuthorityRefusal(card as never);
      if (row.starts) expect(refusal).toBeUndefined();
      else expect(refusal).toStartWith(NOT_STARTED_BY_ITSELF);
    });
  }
  void jsonBody;
});

describe('what the owner decided about a plan is told to the task’s lead, through real Asks', () => {
  /** The lines Asks holds to be typed into a ferret about one task: the real outbox of the real Asks, read where its delivery job reads it. */
  const toldAbout = async (task: TaskId) => {
    const read = await rig
      .db()
      .read<{ effect_id: string; payload: string }>("SELECT effect_id, payload FROM outbox WHERE kind = 'deliver'");
    if (!read.ok) throw new Error('the outbox could not be read');
    return read.value
      .map(row => ({ effect: row.effect_id, ...(JSON.parse(row.payload) as { ferret: string; text: string }) }))
      .filter(line => line.text.includes(`&${task}`));
  };

  const toldLines = async (task: TaskId): Promise<readonly string[]> => (await toldAbout(task)).map(line => line.text);

  const raised = async (task: TaskId, owner: string, options?: Parameters<typeof rigged>[1]) => {
    const set = await rigged([{ id: task, askedBy: 'person', owner }], options);
    await set.wiring.service.write(task, { markdown: spec() }, OWNER);
    return { ...set, agenda: await set.agendaOf(`board.spec:${task}:v1`) };
  };

  test('Approve: the lead hears it once, after the answer is recorded and not before', async () => {
    const { reply, drain, agenda } = await raised(id(61), 'lead-61');
    await reply(agenda, 'approve');
    // The hook Asks calls before it records the answer writes nothing and tells nobody.
    expect(await toldAbout(id(61))).toEqual([]);
    await drain();
    expect(await toldAbout(id(61))).toEqual([
      expect.objectContaining({
        ferret: 'lead-61',
        text: 'The owner approved the spec of &F61 (version 1): go on with it.',
      }),
    ]);
  });

  test('Change: the lead gets his words WHOLE, not cut where the note on the task is cut', async () => {
    const { world, reply, drain, agenda } = await raised(id(62), 'lead-62');
    // The most the app lets him write is 2,048 characters; with the words of the note around it, the task's note cuts the end of this.
    const long = `${'make the lid smaller. '.repeat(90)}and keep the hinge.`;
    expect(long.length).toBeGreaterThan(1990);
    expect(long.length).toBeLessThanOrEqual(2048);
    await reply(agenda, 'change', long);
    await drain();
    const told = await toldAbout(id(62));
    expect(told).toHaveLength(1);
    expect(told[0]?.ferret).toBe('lead-62');
    // His text ends with a dot: no second dot before the next sentence.
    expect(told[0]?.text).toBe(`The owner wants changes to the spec of &F62 (version 1): ${long} Write a new version.`);
    // The note on the task is cut at 2,000; that is not what the lead reads.
    expect(JSON.stringify(world.store.cards.get(id(62))?.history.filter(event => event.type === 'note'))).not.toContain(
      'and keep the hinge',
    );
  });

  test('Change: words with no dot at the end get one; a Change with no words says so and tells the lead to ask the owner', async () => {
    const withWords = await raised(id(73), 'lead-73');
    await withWords.reply(withWords.agenda, 'change', 'make it smaller');
    await withWords.drain();
    expect((await toldAbout(id(73))).map(line => line.text)).toEqual([
      'The owner wants changes to the spec of &F73 (version 1): make it smaller. Write a new version.',
    ]);
    const noWords = await raised(id(74), 'lead-74');
    await noWords.reply(noWords.agenda, 'change');
    await noWords.drain();
    expect((await toldAbout(id(74))).map(line => line.text)).toEqual([
      'The owner wants changes to the spec of &F74 (version 1) but wrote no words: ask the owner what to change, then write a new version.',
    ]);
  });

  test('Not now: the lead is told it is parked and not to go on', async () => {
    const { reply, drain, agenda } = await raised(id(63), 'lead-63');
    await reply(agenda, 'not-now');
    await drain();
    expect((await toldAbout(id(63))).map(line => line.text)).toEqual([
      'The owner parked &F63 for now: do not go on with it until the owner asks for it.',
    ]);
  });

  test('a replay, a second drain and the same click twice are still ONE line', async () => {
    const { wiring, reply, drain, agenda } = await raised(id(64), 'lead-64');
    await reply(agenda, 'approve', undefined, CLICK_1);
    await reply(agenda, 'approve', undefined, CLICK_1).catch(() => undefined);
    await drain();
    // The feed is read from an old cursor again (a crash before it moved), and the wake-up replays: the same answer id.
    for (const row of (await boardView().answers({})).rows)
      await wiring.apply(entryOfKey(row.raiseKey ?? ''), row as never, true);
    await drain();
    expect(await toldAbout(id(64))).toHaveLength(1);
  });

  test('a lead that cannot be told for now: the answer waits, nothing is lost, and the next try tells it once', async () => {
    const tellFails = { left: 1 };
    const { world, reply, drain, agenda } = await raised(id(65), 'lead-65', { tellFails });
    await reply(agenda, 'approve');
    // The first drain says the answer was not finished (it throws, and the daemon's drain job says it once and goes on).
    await drain().catch(() => undefined);
    // The write is done and the lead is not told yet: the feed counts the answer as owed and tries it again.
    expect(world.store.cards.get(id(65))?.work?.stage).toBe('work');
    expect(await toldAbout(id(65))).toEqual([]);
    await drain();
    expect(await toldAbout(id(65))).toHaveLength(1);
    expect(world.store.cards.get(id(65))?.history.filter(event => event.type === 'spec-approved')).toHaveLength(1);
  });

  test('the board dying between the write and the send: the replay after the restart tells, and only once', async () => {
    const tellFails = { left: 1 };
    const { world, wiring, reply, agenda } = await raised(id(66), 'lead-66', { tellFails });
    await reply(agenda, 'approve');
    const row = (await boardView().answers({})).rows.find(each => each.raiseKey === 'board.spec:F66:v1');
    // First delivery: the write is made, then the send fails (as a crash there would).
    const first = await wiring.apply(entryOfKey(row?.raiseKey ?? ''), row as never, true);
    expect(first).toMatchObject({ kind: 'transient' });
    expect(world.store.cards.get(id(66))?.work?.stage).toBe('work');
    // After the restart the same answer comes again: its write is found by the answer id, and the line is sent.
    expect(await wiring.apply(entryOfKey(row?.raiseKey ?? ''), row as never, true)).toBe('applied');
    expect(await wiring.apply(entryOfKey(row?.raiseKey ?? ''), row as never, true)).toBe('applied');
    expect(await toldAbout(id(66))).toHaveLength(1);
    expect(world.store.cards.get(id(66))?.history.filter(event => event.type === 'spec-approved')).toHaveLength(1);
  });

  test('a replay whose words changed meanwhile (the dispatch switch turned) is "already told", not "try again": one line, and the next answer goes through', async () => {
    const options: { goesOn: 'board' | 'lead' } = { goesOn: 'lead' };
    // One rig for both tasks: the hook Asks calls is the one the last wiring registered.
    const set = await rigged(
      [
        { id: id(78), askedBy: 'person', owner: 'lead-78' },
        { id: id(79), askedBy: 'person', owner: 'lead-79' },
      ],
      options,
    );
    await set.wiring.service.write(id(78), { markdown: spec() }, OWNER);
    await set.wiring.service.write(id(79), { markdown: spec() }, OWNER);
    await set.reply(await set.agendaOf('board.spec:F78:v1'), 'approve');
    await set.drain();
    expect(await toldAbout(id(78))).toHaveLength(1);
    // The board dies before the feed's cursor moved, the switch is turned, and the same answer comes again: the same send id, other words.
    options.goesOn = 'board';
    const row = (await boardView().answers({})).rows.find(each => each.raiseKey === 'board.spec:F78:v1');
    expect(await set.wiring.apply(entryOfKey(row?.raiseKey ?? ''), row as never, true)).toBe('applied');
    expect(await toldAbout(id(78))).toHaveLength(1);
    // The answers that come after it are not held behind it.
    await set.reply(await set.agendaOf('board.spec:F79:v1'), 'approve');
    await set.drain();
    expect(set.world.store.cards.get(id(79))?.work?.stage).toBe('work');
    expect(await toldAbout(id(79))).toHaveLength(1);
  });

  const AT = '2026-12-19T16:00:00.000Z';
  const causes = (act: 'stop' | 'revive', actor: object) =>
    ({ kind: 'read', causes: [{ at: AT, act, actor, bootId: 'b1' }] }) as never;
  const ENDED = { ended: 'completed', causes: causes('stop', { kind: 'ferret', id: 'lead-ended' }) } as const;
  const BY_OWNER = { ended: 'stopped', causes: causes('stop', { kind: 'owner' }) } as const;
  const BY_WARDEN = { ended: 'stopped', causes: causes('stop', { kind: 'warden' }) } as const;
  const FULL = { by: 'device:phone', mayStartFerrets: true } as const;
  const LIMITED = { by: 'device:phone', mayStartFerrets: false } as const;
  /** An answer from before Asks said it: nobody knows what the device may do. */
  const UNKNOWN = { by: 'device:phone' } as const;
  const lineItems = async (set: Awaited<ReturnType<typeof rigged>>, task: TaskId) => {
    const found = await set.view.find({ keyPrefix: `board.lead-line:${task}:`, state: ['open'] });
    return await Promise.all(
      found.rows.map(async row => {
        const read = await topics.readAgenda(row.id as never, { existing: false });
        const round = read?.agenda.rounds.at(-1);
        return { id: row.id, context: read?.agenda.context ?? '', action: round?.action };
      }),
    );
  };

  // Each cell of the rule: who stopped it, what the owner said and from where. `told`: how many lines went out (each starts a ferret that does not
  // run); `items`: how many questions the owner has. A task has an id of its own in each.
  const CELLS = [
    [300, 'runs, yes', 'running', 'approve', FULL, 'lead', 1, 0],
    [301, 'runs, yes, a device that may not', 'running', 'approve', LIMITED, 'held', 1, 0],
    [302, 'ended by itself, yes', ENDED, 'approve', FULL, 'lead', 1, 0],
    [303, 'ended by itself, yes, and nobody knows the device: as before', ENDED, 'approve', UNKNOWN, 'lead', 1, 0],
    [304, 'ended by itself, yes, a device that may not', ENDED, 'approve', LIMITED, 'held', 0, 1],
    [305, 'ended by itself, yes, the board starts the rounds and says it then', ENDED, 'approve', FULL, 'board', 0, 0],
    [306, 'ended by itself, changes', ENDED, 'change', FULL, 'lead', 1, 0],
    [307, 'ended by itself, changes, a device that may not', ENDED, 'change', LIMITED, 'lead', 0, 1],
    [308, 'ended by itself, not now', ENDED, 'not-now', FULL, 'lead', 0, 0],
    [309, 'stopped by the owner, yes', BY_OWNER, 'approve', FULL, 'lead', 0, 1],
    [310, 'stopped by the Warden, yes', BY_WARDEN, 'approve', FULL, 'lead', 0, 1],
    [311, 'stopped by the Warden, yes, nobody knows the device', BY_WARDEN, 'approve', UNKNOWN, 'lead', 0, 1],
    [312, 'stopped by the Warden, changes', BY_WARDEN, 'change', FULL, 'lead', 0, 1],
    [
      313,
      'stopped by the owner, the board starts the rounds and asks itself',
      BY_OWNER,
      'approve',
      FULL,
      'board',
      0,
      0,
    ],
    [314, 'stopped by the owner, not now', BY_OWNER, 'not-now', FULL, 'lead', 0, 0],
    [
      315,
      'nobody can tell who stopped it',
      { ended: 'stopped', causes: { kind: 'unavailable' } },
      'approve',
      FULL,
      'lead',
      0,
      1,
    ],
    [316, 'gone for good', { ended: 'gone', causes: { kind: 'absent' } }, 'approve', FULL, 'lead', 0, 1],
  ] as const;
  for (const [n, name, ferret, choice, who, goesOn, lines, items] of CELLS)
    test(`${name}: ${String(lines)} line, ${String(items)} question`, async () => {
      const task = id(n);
      const set = await raised(task, `lead-${String(n)}`, { goesOn, ferret: ferret as never });
      await set.reply(set.agenda, choice, choice === 'change' ? 'make it smaller' : undefined, undefined, who);
      await set.drain();
      for (let look = 0; look < 3; look += 1) await set.lead.look();
      expect(await toldAbout(task)).toHaveLength(lines);
      expect(await lineItems(set, task)).toHaveLength(items);
      // What was decided is never lost: a line that did not go out, and that nothing else says, is a note on the task.
      expect(set.notes).toHaveLength(lines === 0 && goesOn !== 'board' ? 1 : 0);
      expect(set.warned).toEqual([]);
      // It runs again, by whatever way: what waited goes out once, and the question is over.
      set.options.ferret = 'running';
      for (let look = 0; look < 3; look += 1) await set.lead.look();
      expect(await toldAbout(task)).toHaveLength(lines === 0 && goesOn !== 'board' && choice !== 'not-now' ? 1 : lines);
      expect(await lineItems(set, task)).toEqual([]);
    });

  test('Start: refused from a device that may not, else the line goes out with that press and starts it, once', async () => {
    const task = id(320);
    const set = await raised(task, 'lead-320', { ferret: BY_WARDEN as never });
    await set.reply(set.agenda, 'approve', undefined, undefined, FULL);
    await set.drain();
    const [item] = await lineItems(set, task);
    expect(item?.context).toContain('the Warden stopped its ferret');
    expect(item?.action).toMatchObject({ type: 'choice', options: [{ id: 'start', label: 'Start' }, { id: 'leave' }] });
    for (const who of [LIMITED, UNKNOWN, { by: 'host' }])
      expect(set.reply(item?.id as string, 'start', undefined, undefined, who)).rejects.toThrow();
    await set.drain();
    expect(await toldLines(task)).toEqual([]);
    await set.reply(item?.id as string, 'start', undefined, undefined, FULL);
    await set.drain();
    expect(await toldLines(task)).toEqual(['The owner approved the spec of &F320 (version 1): go on with it.']);
    // the same answer read again (the daemon ended before the cursor moved), and the ferret comes up
    const row = (await boardView().answers({})).rows.find(each => each.raiseKey?.startsWith('board.lead-line:F320:'));
    expect(await set.lead.answer(entryOfKey(row?.raiseKey ?? ''), row as never, true)).toBe('applied');
    set.options.ferret = 'running';
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    expect(await toldLines(task)).toHaveLength(1);
  });

  test('Start, and it does not come up within ten minutes: asked again, and the next press sends again', async () => {
    const task = id(321);
    const set = await raised(task, 'lead-321', { ferret: BY_OWNER as never });
    await set.reply(set.agenda, 'approve', undefined, undefined, FULL);
    await set.drain();
    await set.reply((await lineItems(set, task))[0]?.id as string, 'start', undefined, undefined, FULL);
    await set.drain();
    const pressed = (await boardView().answers({})).rows.find(each =>
      each.raiseKey?.startsWith('board.lead-line:F321:'),
    )?.at;
    const after = (minutes: number) => new Date(Date.parse(pressed as string) + minutes * 60_000).toISOString();
    set.options.now = after(9);
    await set.lead.look();
    expect(await lineItems(set, task)).toEqual([]);
    set.options.now = after(10);
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    const [item, ...more] = await lineItems(set, task);
    expect(more).toEqual([]);
    expect(item?.context).toContain('did not come up');
    await set.reply(item?.id as string, 'start', undefined, undefined, FULL);
    await set.drain();
    expect(await toldAbout(task)).toHaveLength(2);
  });

  test('while Asks does not say what a device may do, the item shows the way by its page and offers no press that would be refused', async () => {
    const task = id(322);
    const set = await raised(task, 'lead-322', { ferret: BY_WARDEN as never });
    await set.reply(set.agenda, 'approve', undefined, undefined, UNKNOWN);
    await set.drain();
    const [item] = await lineItems(set, task);
    expect(item?.action).toEqual({ type: 'got-it' });
    // closed with "Got it", it does not come back, and the line still waits
    const read = await topics.readAgenda(item?.id as never, { existing: false });
    await topics.answerAgenda(
      'asks',
      item?.id as never,
      { etag: read?.etag as never, reply: { type: 'got-it' } },
      { ...meta(), by: 'device:phone' },
    );
    await set.drain();
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    expect(await lineItems(set, task)).toEqual([]);
    expect(await toldAbout(task)).toEqual([]);
    // stopped once more since: that is another trouble
    set.options.ferret = {
      ended: 'stopped',
      causes: { kind: 'read', causes: [{ at: NOW, act: 'stop', actor: { kind: 'owner' }, bootId: 'b1' }] },
    } as never;
    await set.lead.look();
    expect(await lineItems(set, task)).toHaveLength(1);
  });

  test('Leave it: its ferret stays stopped, nobody is asked again, and the words still wait for it', async () => {
    const task = id(323);
    const set = await raised(task, 'lead-323', { ferret: BY_OWNER as never });
    await set.reply(set.agenda, 'change', 'make it smaller', undefined, FULL);
    await set.drain();
    await set.reply((await lineItems(set, task))[0]?.id as string, 'leave', undefined, undefined, LIMITED);
    await set.drain();
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    expect(await lineItems(set, task)).toEqual([]);
    expect(await toldAbout(task)).toEqual([]);
    set.options.ferret = 'running';
    await set.lead.look();
    expect(await toldLines(task)).toEqual([
      'The owner wants changes to the spec of &F323 (version 1): make it smaller. Write a new version.',
    ]);
  });

  test('a newer plan makes the old words untrue: they are not told, and their question is closed', async () => {
    const task = id(324);
    const set = await raised(task, 'lead-324', { ferret: BY_WARDEN as never });
    await set.reply(set.agenda, 'change', 'make it smaller', undefined, FULL);
    await set.drain();
    expect(await lineItems(set, task)).toHaveLength(1);
    await set.wiring.service.write(task, { markdown: spec() }, OWNER);
    set.options.ferret = 'running';
    await set.lead.look();
    expect(await lineItems(set, task)).toEqual([]);
    expect(await toldAbout(task)).toEqual([]);
  });

  test('no lead that can be named: nobody is told, and the owner’s word is noted on the task where the page says to write a line', async () => {
    const { notes, reply, drain, agenda } = await raised(id(68), 'not a ferret!');
    await reply(agenda, 'approve');
    await drain();
    expect(await toldAbout(id(68))).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.task).toBe('F68');
    expect(notes[0]?.text).toContain('could not tell the lead');
    expect(notes[0]?.text).toContain('The owner approved the spec of &F68 (version 1)');
  });

  test('with the board’s own dispatch on, the lead is told the board starts it, not to do the work', async () => {
    const { reply, drain, agenda } = await raised(id(69), 'lead-69', { goesOn: 'board' });
    await reply(agenda, 'approve');
    await drain();
    expect((await toldAbout(id(69))).map(line => line.text)).toEqual([
      'The owner approved the spec of &F69 (version 1): the board starts it.',
    ]);
  });

  test('a yes that starts nothing: the lead is told so, and waits for no start that never comes', async () => {
    const { reply, drain, agenda } = await raised(id(98), 'lead-98', { goesOn: 'held' });
    await reply(agenda, 'approve');
    await drain();
    expect((await toldAbout(id(98))).map(line => line.text)).toEqual([
      'The owner said yes: the spec of &F98 (version 1) was approved or moved from a device that may not start ferrets, or without the passkey this computer asks for each time: it does not start by itself; go on with it.',
    ]);
  });

  test('fy task approve typed at the machine: the same line, once; a second press and a stale version tell nobody', async () => {
    const { wiring, reply, drain, agenda } = await raised(id(70), 'lead-70');
    await wiring.service.approve(id(70), { version: 1 }, OWNER);
    // The same call is what the app's Approve button makes (the task page and the item's spec tab): the yes closes the agenda it
    // answers, and an answer to that agenda after it is refused and tells nobody: one line, not two.
    await reply(agenda, 'approve').catch(() => undefined);
    await drain().catch(() => undefined);
    await wiring.service.approve(id(70), { version: 1 }, OWNER).catch(() => undefined);
    await wiring.service.approve(id(70), { version: 9 }, OWNER).catch(() => undefined);
    const told = await toldAbout(id(70));
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toBe('The owner approved the spec of &F70 (version 1): go on with it.');
  });

  /** EVERYTHING Asks was told to deliver, unfiltered: to whom, and the exact words. */
  const wholeOutbox = async () => {
    const read = await rig
      .db()
      .read<{ payload: string }>("SELECT payload FROM outbox WHERE kind = 'deliver' ORDER BY rowid");
    if (!read.ok) throw new Error('the outbox could not be read');
    return read.value.map(row => {
      const sent = JSON.parse(row.payload) as { ferret: string; text: string };
      return { ferret: sent.ferret, text: sent.text };
    });
  };

  // lizzette's condition for `board` among the tellers (PR 4744): the board tells the ONE lead of the ONE task the owner answered,
  // that one sentence, and nobody and nothing else. The outbox is read whole: a line to another ferret or to a helper, or an
  // extra line with other words (even one that names no task), cannot be filtered away unseen. The tests of this file share one Asks
  // database, so "whole" is everything written since this test began (the outbox only grows: what stood before it is checked unchanged).
  const WHOLE = [
    {
      choice: 'approve',
      first: 81,
      text: 'The owner approved the spec of &F81 (version 1): go on with it.',
      words: undefined,
    },
    {
      choice: 'change',
      first: 85,
      text: 'The owner wants changes to the spec of &F85 (version 1): make the lid round. Write a new version.',
      words: 'make the lid round',
    },
    {
      choice: 'not-now',
      first: 89,
      text: 'The owner parked &F89 for now: do not go on with it until the owner asks for it.',
      words: undefined,
    },
  ] as const;
  for (const each of WHOLE) {
    test(`the whole outbox after ${each.choice}: exactly one row, to that task's own lead, with that exact sentence (bystanders with their own lead and helper hear nothing)`, async () => {
      const older = await wholeOutbox();
      const [target, bystander, helped] = [id(each.first), id(each.first + 1), id(each.first + 2)];
      const set = await rigged([
        { id: target, askedBy: 'person', owner: `lead-${each.first}`, assignee: `helper-${each.first}` },
        { id: bystander, askedBy: 'person', owner: `lead-${each.first + 1}` },
        { id: helped, askedBy: 'person', owner: `lead-${each.first + 2}`, assignee: `helper-${each.first + 2}` },
      ]);
      for (const task of [target, bystander, helped]) await set.wiring.service.write(task, { markdown: spec() }, OWNER);
      expect(await wholeOutbox()).toEqual(older);

      await set.reply(await set.agendaOf(`board.spec:${target}:v1`), each.choice, each.words);
      await set.drain();
      await set.drain();

      const now = await wholeOutbox();
      expect(now.slice(0, older.length)).toEqual(older);
      expect(now.slice(older.length)).toEqual([{ ferret: `lead-${each.first}`, text: each.text }]);
    });
  }

  test('a yes that leaves the task blocked names only what is still open (one dependency done long ago, one not)', async () => {
    const set = await rigged([
      { id: id(75), askedBy: 'person', owner: 'lead-75', waitsOn: [id(80), id(76)] },
      { id: id(76), askedBy: 'person', owner: 'lead-75' },
      { id: id(80), askedBy: 'person', owner: 'lead-75', done: true },
    ]);
    await set.wiring.service.write(id(75), { markdown: spec() }, OWNER);
    await set.reply(await set.agendaOf('board.spec:F75:v1'), 'approve');
    await set.drain();
    expect(set.world.store.cards.get(id(75))?.work?.stage).toBe('spec');
    expect((await toldAbout(id(75))).map(line => line.text)).toEqual([
      'The owner approved the spec of &F75 (version 1): it still waits for &F76; go on when it is free.',
    ]);
  });

  test('fy task approve when the lead cannot be told for now: the yes stands, the command does not fail, and the word is noted on the task', async () => {
    const { notes, wiring } = await raised(id(77), 'lead-77', { tellFails: { left: 1 } });
    await wiring.service.approve(id(77), { version: 1 }, OWNER);
    expect(await toldAbout(id(77))).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toContain('could not tell lead-77');
    expect(notes[0]?.text).toContain('The owner approved the spec of &F77 (version 1): go on with it.');
  });

  test('a lead’s own yes is not the owner’s word: nobody is told "the owner approved"', async () => {
    const { wiring } = await raised(id(71), 'lead-71');
    await wiring.service
      .approve(id(71), { version: 1 }, { kind: 'ferret', ferret: 'lead-71' } as never)
      .catch(() => undefined);
    expect(await toldAbout(id(71))).toEqual([]);
  });

  test('an answer to a version that was replaced is refused as stale and tells nobody', async () => {
    const { wiring, reply, drain, agenda } = await raised(id(72), 'lead-72');
    await reply(agenda, 'approve');
    await wiring.service.write(id(72), { markdown: spec() }, OWNER);
    await drain();
    expect(await toldAbout(id(72))).toEqual([]);
  });
});

describe('a question about rounds that did not start, through real Asks', () => {
  const GONE = 'its ferret is gone and cannot go on';
  const asked = async () => {
    const { made } = await rigged([]);
    const asks = new RoundsAsks(boardView(), async () => true);
    const ask = async (
      n: number,
      version: number,
      why: string,
      about: 'gone' | 'start',
      history = workTask().history,
    ) =>
      await asks.ask(
        { ...workTask({}, { history }), id: id(n) },
        version,
        { ferret: 'lead', id: made.id },
        {
          why,
          about,
          code: about === 'gone' ? 'gone' : 'needs-yes',
        },
      );
    const openOf = async (n: number): Promise<readonly string[]> => [...(await asks.open(id(n)))];
    return { asks, ask, openOf };
  };

  const wrote = (kind: 'owner' | 'ferret') =>
    [
      { seq: 1, at: '2036-01-01T00:00:00.000Z', actor: { kind, id: 'lanie-1' }, type: 'note', text: 'a note' },
    ] as unknown as ReturnType<typeof workTask>['history'];

  test.each([
    [201, 'the same reason once the owner wrote on the task', GONE, 'gone'],
    [202, 'another reason', 'it may cost more than was agreed', 'start'],
  ] as const)(
    'answered with "Got it", a ferret’s note brings nothing back, and the next one is a new item: &F%i, %s',
    async (n, _when, why, about) => {
      const { ask, openOf } = await asked();
      await ask(n, 1, GONE, 'gone');
      await ask(n, 1, GONE, 'gone');
      const [first, ...more] = await openOf(n);
      expect(more).toEqual([]);
      const read = await topics.readAgenda(first as never, { existing: false });
      if (read === undefined) throw new Error('no agenda');
      const reply = { etag: read.etag, reply: { type: 'got-it' } } as const;
      await topics.answerAgenda('asks', first as never, reply, { ...meta(), by: 'host' });
      expect(await openOf(n)).toEqual([]);
      await ask(n, 1, GONE, 'gone', wrote('ferret'));
      expect(await openOf(n)).toEqual([]);
      await ask(n, 1, why, about, wrote('owner'));
      const [second] = await openOf(n);
      expect(second).toBeDefined();
      expect(second).not.toBe(first as string);
    },
  );

  test('another reason replaces the open one', async () => {
    const { ask, openOf } = await asked();
    await ask(203, 1, GONE, 'gone');
    const before = await openOf(203);
    await ask(203, 1, 'it may cost more than was agreed', 'start');
    expect(await openOf(203)).toHaveLength(1);
    expect(await openOf(203)).not.toEqual(before);
  });

  test('one of an older version is found with the task, and closed when it is over', async () => {
    const { asks, ask, openOf } = await asked();
    await ask(20, 1, 'w', 'start');
    await ask(20, 2, 'w', 'start');
    await ask(204, 1, 'w', 'start');
    expect(await openOf(20)).toHaveLength(2);
    await asks.closeOver(async each => each.task === id(20) && each.version === 1);
    expect(await openOf(20)).toHaveLength(1);
    expect(await openOf(204)).toHaveLength(1);
  });
});
