/**
 * The spec's yes and a topic's word through the REAL Asks (a real `asks.sqlite` on a real worker thread, the real `TopicsService`
 * and `TopicFieldsService`, the real answers feed): no substitute port stands in for Asks here. What the reviewers' probes found
 * (the owner's answer to the topic question could never be saved; a second task on the same unanswered topic could not raise its
 * yes; a replayed answer stranded Approve and wrote Change twice) is proved on the stores themselves.
 */
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ApplyingAnswer, AskId, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { TopicFieldsService } from '../../../../../core/asks/daemon/lib/topics/fields.ts';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import {
  CardCreateRequestSchema,
  type Task,
  type TaskId,
  type TriageRecord,
  requiredSections,
  triageDepth,
} from '../../../contract/index.ts';
import { AnswerFeed, type FeedOutcome } from '../../../daemon/adapters/answer-feed.ts';
import { DroppedAsks } from '../../../daemon/adapters/dropped-asks.ts';
import { AsksThreads, allRows, entryOfKey } from '../../../daemon/adapters/asks.ts';
import { AsksSpecAsks } from '../../../daemon/adapters/spec-asks.ts';
import { isLineEntry } from '../../../daemon/adapters/line-asks.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/serial.ts';
import type { LineFacts } from '../../../daemon/lib/work/line-rule.ts';
import { leadLinesWiring } from '../../../daemon/lead-lines-wiring.ts';
import { OwnerAnswers } from '../../../daemon/adapters/owner-answers.ts';
import { ConversationLedger } from '../../../daemon/adapters/owner-said.ts';
import { hisPressFor } from '../../../daemon/lib/work/his-press.ts';
import { specWiring } from '../../../daemon/spec-wiring.ts';
import { boardTask, PROJECT } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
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
  topics = new TopicsService({
    ...deps,
    activity: () => 'unavailable',
    // The ferrets here work in one project.
    ferretFacts: async () => ({ ended: false, project: 'garden' }),
  });
  fields = new TopicFieldsService({ ...deps, topics });
});
afterAll(async () => await rig.dispose());

const meta = () => ({ requestId: crypto.randomUUID() });

/**
 * What stands on a topic: the rows the topic lists, then the board's open questions no item shows yet. Those ask for a yes and are seen on an item only, so
 * the topic lists none of them until a ferret writes that item; the question itself stands and is answered as ever.
 */
const standingOn = async (topic: string): Promise<readonly { readonly id: AskId; readonly state: string }[]> => {
  const listed = (await topics.readTopic(topic as never, { existing: false }))?.agendas ?? [];
  const seen = new Set(listed.map(each => each.id));
  const alone: { readonly id: AskId; readonly state: string }[] = [];
  for (const row of await allRows(rig.service().view('board'), { keyPrefix: 'board.', state: ['open'] })) {
    if (seen.has(row.id)) continue;
    const read = await topics.readAgenda(row.id, { existing: false });
    if (read?.topic === topic && read.onItemOnly === true) alone.push({ id: row.id, state: 'open' });
  }
  return [...listed, ...alone];
};
const CLICK_1 = '11111111-1111-4111-8111-111111111111' as const;
const CLICK_2 = '22222222-2222-4222-8222-222222222222' as const;
const record: TriageRecord = triage();
const spec = (record: TriageRecord = triage()): string =>
  [
    '# Spec',
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- as it was [rule]' : 'said',
      '',
    ]),
    '## Fits with the open work',
    '- nothing fits: these tests are about something else',
    '',
  ].join('\n');

/** The same plan with its goals and checks the way the rounds read them: with Loops on, a plan they cannot read is refused when it is written. */
const FORM: Readonly<Record<string, string>> = {
  'Done when': '- G1: a name not in use comes back unchanged',
  'Built check': '- run: bun test packages/x (proves G1)',
};
const roundsSpec = (record: TriageRecord = triage()): string => {
  const names = [...new Set([...requiredSections(record.kind, triageDepth(record)), ...Object.keys(FORM)])];
  return [
    '# Spec',
    ...names.flatMap(name => [`## ${name}`, FORM[name] ?? (name === 'Decisions' ? '- as it was [rule]' : 'said'), '']),
  ].join('\n');
};

/** The board's own view of Asks, composed the way the daemon composes it (`core/asks/daemon/index.ts`). */
const boardView = (tellFails?: { left: number }, topicsOff: () => boolean = () => false): AsksApiV2 => {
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
    raiseAgenda: (agenda, requestMeta, ferret) => topics.raiseAgenda('board', agenda, requestMeta, ferret),
    standingTopic: input => topics.standingTopic('board', input),
    topicFields: topic => fields.topicFields(topic),
    readTopic: topic => topics.readTopic(topic as never, { existing: false }),
    topicEnd: async topic => `A${String(await topics.topicEnd(Number(topic.slice(1))))}` as never,
    topicsJoinedAll: async topic =>
      (await topics.topicsJoinedAll(Number(topic.slice(1)))).map(n => `A${String(n)}` as never),
    setTopicAutonomy: (topic, autonomy, proof, requestMeta) =>
      fields.setTopicAutonomy('board', topic, autonomy, proof, requestMeta),
  };
  return new Proxy(view, {
    get: (target, property) => {
      // What the view lacks while the Topics plugin is off.
      if (topicsOff() && (property === 'standingTopic' || property === 'setTopicAutonomy')) return undefined;
      if (topicsOff() && property === 'topicFields') return async () => undefined;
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
    triage?: TriageRecord;
  }[],
  options: {
    readonly dispatching?: boolean;
    readonly tellFails?: { left: number };
    readonly rounds?: boolean;
    /** What was decided: loop or no loop. */
    readonly loops?: MemoryLoopDecisions;
    /** How every ferret of these tasks stands; it runs when a test says nothing. */
    ferret?: Extract<LineFacts['lead'], object> | 'running';
    /** The records of the ferrets are not all read yet: nobody is found. */
    loading?: boolean;
    /** Every task still waits on another one. */
    waiting?: boolean;
    /** Nobody knows a name for the ferret. */
    nameless?: boolean;
    /** The Topics plugin is off, and the tasks lie on no topic. */
    topicsOff?: boolean;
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
        work: {
          kind: 'make',
          stage: task.done === true ? 'done' : 'spec',
          triage: task.triage ?? record,
          ...(options.topicsOff === undefined ? { topic } : {}),
        },
      }),
    ),
  );
  const view = boardView(options.tellFails, () => options.topicsOff === true);
  const notes: { task: string; text: string; requestId: string }[] = [];
  const warned: string[] = [];
  const note = async (task: string, text: string, requestId: string) => void notes.push({ task, text, requestId });
  const state = new Map<unknown, unknown>();
  const stands = () =>
    options.loading === true ? ({ ended: 'gone', causes: { kind: 'absent' } } as const) : (options.ferret ?? 'running');
  // The real rule, the real waiting lines and their question; only Ferrets and the disk are played.
  const lead = leadLinesWiring({
    kernel: {
      state: {
        read: async (file: unknown) => ({ ok: true, value: state.get(file) }),
        write: async (file: unknown, value: unknown) => void state.set(file, value),
      },
    } as never,
    file: 'held-lines' as never,
    asks: view,
    designs: { rows: async () => [] },
    ferrets: {
      rosterComplete: async () => options.loading !== true,
      list: async () =>
        stands() === 'running' ? [...world.store.cards.values()].map(task => ({ id: task.owner })) : [],
      get: async () => {
        const now = stands();
        if (now === 'running' || now.ended === 'gone') return undefined;
        return { cause: { kind: now.ended === 'closed' ? 'clean_exit' : now.ended }, stateAt: now.endedAt };
      },
      causes: async () => {
        const now = stands();
        return now === 'running' ? { kind: 'absent' } : now.causes;
      },
    } as never,
    store: world.store,
    names: { nameOf: async ferret => (options.nameless === true ? ferret : 'nova') },
    machineId: world.ports.machineId as never,
    serial: new KeyedSerial(),
    diagnostics: { warn: message => void warned.push(message) },
    note,
    waits: async () => options.waiting === true,
    holder: async () => undefined,
  });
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
      actorOf: async () => ({ kind: 'owner' }) as never,
      reviews: world.reviews,
      ...(options.loops === undefined ? {} : { loops: options.loops }),
    } as never,
    host: world.board,
    asks: view,
    dispatching: () => options.dispatching === true,
    rounds: { inUse: () => options.rounds === true, repositoryOf: async () => null },
    note,
  });
  /** As the daemon asks them, one after the other. */
  const answered = async (answer: ApplyingAnswer, committed: boolean) => {
    const entry = entryOfKey(answer.raiseKey ?? '');
    return (await wiring.apply(entry, answer, committed)) ?? (isLineEntry(entry) ? ('applied' as const) : undefined);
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
    wordsWith: raiseKey => wiring.wordsWith(entryOfKey(raiseKey)),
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
  const reply = async (agenda: string, choice: string, text?: string, requestId = crypto.randomUUID()) => {
    const read = await topics.readAgenda(agenda as never, { existing: false });
    if (read === undefined) throw new Error('no agenda');
    await topics.answerAgenda(
      'asks',
      agenda as never,
      { etag: read.etag, reply: { type: 'choice', choice, ...(text === undefined ? {} : { text }) } },
      { requestId, by: 'device:phone' },
    );
  };
  const agendas = async () => {
    return await Promise.all(
      (await standingOn(made.id)).map(async each => {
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

    // Two tasks on one UNANSWERED topic: each plan comes to the owner (the topic asks every time), and the topic's question is NOT asked with them.
    await wiring.service.write(id(1), { markdown: spec() }, OWNER);
    await wiring.service.write(id(2), { markdown: spec() }, OWNER);
    const raised = await agendas();
    expect(raised.map(each => each.key).sort()).toEqual(['board.spec:F1:v1', 'board.spec:F2:v1'].sort());
    expect(raised.find(each => each.key === 'board.spec:F1:v1')?.links).toEqual(['F1']);
    expect(raised.find(each => each.key === 'board.spec:F2:v1')?.links).toEqual(['F2']);
    // The owner's yes to the FIRST plan asks nothing more; his yes to the SECOND raises the topic's question, once, as its own item.
    await wiring.service.approve(id(1), { version: 1 }, OWNER);
    expect((await agendas()).some(each => each.key === `board.autonomy:${made.id}`)).toBe(false);
    await wiring.service.approve(id(2), { version: 1 }, OWNER);
    expect((await agendas()).find(each => each.key === `board.autonomy:${made.id}`)?.links).toEqual([]);
    expect((await fields.topicFields(made.id))?.autonomy).toBeUndefined();
    // The question names the topic as it was called when it was asked.
    const question = await agendaOf(`board.autonomy:${made.id}`);
    const asked = await topics.readAgenda(question as never, { existing: false });
    expect(asked?.agenda.premise).toStartWith(
      `Work on the topic “${(await fields.topicFields(made.id))?.title}” needs one answer`,
    );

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

  test('the word said on the topic itself answers the open question about it, once, and it is not asked again', async () => {
    const { made, world, wiring } = await rigged([
      { id: id(11), askedBy: 'agent' },
      { id: id(12), askedBy: 'agent' },
    ]);
    const rows = async () =>
      await rig.store().rows<{ state: string }>({
        sql: 'SELECT state FROM asks WHERE raise_key = ? LIMIT 5',
        params: [`board.autonomy:${made.id}`],
      });
    const stands = async () => (await rows()).some(each => each.state === 'open');
    const heard = async () => await wiring.service.wordSaid({ ferret: 'lead', id: made.id });
    for (const task of [id(11), id(12)]) {
      await wiring.service.write(task, { markdown: spec() }, OWNER);
      await wiring.service.approve(task, { version: 1 }, OWNER);
    }
    // A topic written with no word on it answers nothing.
    await heard();
    expect(await stands()).toBe(true);
    const read = await topics.readTopic(made.id, { existing: false });
    await topics.replaceTopic(
      'asks',
      made.id,
      { etag: read?.etag, topic: { ...read?.topic, autonomy: 'ask' } } as never,
      { ...meta(), by: 'host' },
    );
    await heard();
    expect(await stands()).toBe(false);
    expect((await topics.readTopic(made.id, { existing: false }))?.topic.autonomy).toBe('ask');
    world.store.cards.set(
      id(13),
      boardTask({
        id: id(13),
        askedBy: 'agent',
        work: { kind: 'make', stage: 'spec', triage: triage(), topic: { ferret: 'lead', id: made.id } },
      }),
    );
    await wiring.service.write(id(13), { markdown: spec() }, OWNER);
    await wiring.service.approve(id(13), { version: 1 }, OWNER);
    expect(await stands()).toBe(false);
    expect(await rows()).toHaveLength(1);
  });

  test('a join ends the question about the joined topic’s word, each Undo asks it again as the next round, once, and an answer to a later round counts', async () => {
    const { made, world, wiring, reply, agendaOf, drain } = await rigged([
      { id: id(97), askedBy: 'agent' },
      { id: id(971), askedBy: 'agent' },
    ]);
    const open = async (key: string) =>
      (
        await rig.store().rows<{ id: number }>({
          sql: "SELECT id FROM asks WHERE raise_key = ? AND state = 'open' LIMIT 5",
          params: [key],
        })
      ).length;
    const word = `board.autonomy:${made.id}`;
    await wiring.service.write(id(97), { markdown: spec() }, OWNER);
    await wiring.service.write(id(971), { markdown: spec() }, OWNER);
    await wiring.service.approve(id(97), { version: 1 }, OWNER);
    await wiring.service.approve(id(971), { version: 1 }, OWNER);
    expect(await open(word)).toBe(1);

    const other = (
      await topics.createTopic(
        'asks',
        { topic: { title: 'Garden', premise: 'Garden.', tabs: [] } },
        { ...meta(), by: 'host' },
      )
    ).id;
    // One more plan on that topic, written and approved after the Undo that follows.
    const plan = async (n: number) => {
      world.store.cards.set(
        id(n),
        boardTask({
          id: id(n),
          askedBy: 'agent',
          work: { kind: 'make', stage: 'spec', triage: triage(), topic: { ferret: 'lead', id: made.id } },
        }),
      );
      await wiring.service.write(id(n), { markdown: spec() }, OWNER);
      // A plan on that topic still comes to the owner: nothing lets it go on by itself.
      expect(await open(`board.spec:F${String(n)}:v1`)).toBe(1);
      await wiring.service.approve(id(n), { version: 1 }, OWNER);
    };

    await topics.joinTopics('host', other, { from: [made.id] });
    // The question was about the joined topic alone: it ended with the join.
    expect(await open(word)).toBe(0);
    await topics.unjoinTopic('host', made.id);
    await plan(972);
    // Asked again as the next round, under a key of its own; a further plan asks nothing more.
    expect(await open(`${word}:r2`)).toBe(1);
    await plan(973);
    expect(await open(`${word}:r2`)).toBe(1);
    expect(await open(`${word}:r3`)).toBe(0);
    expect((await fields.topicFields(made.id))?.autonomy).toBeUndefined();

    // Joined and taken back again: the second round ends with the join, and the third is asked.
    await topics.joinTopics('host', other, { from: [made.id] });
    expect(await open(`${word}:r2`)).toBe(0);
    await topics.unjoinTopic('host', made.id);
    await plan(974);
    expect(await open(`${word}:r3`)).toBe(1);

    // The owner's answer to a later round is the topic's word.
    await reply(await agendaOf(`${word}:r3`), 'own');
    await drain();
    expect((await fields.topicFields(made.id))?.autonomy).toBe('own');
  });

  test('a question about a topic’s word that the owner dismissed stays the last word: after a join and its Undo, a new plan asks nothing more', async () => {
    const { made, world, wiring, agendaOf } = await rigged([
      { id: id(98), askedBy: 'agent' },
      { id: id(981), askedBy: 'agent' },
    ]);
    const word = `board.autonomy:${made.id}`;
    const count = async () =>
      (
        await rig
          .store()
          .rows<{ id: number }>({ sql: 'SELECT id FROM asks WHERE raise_key LIKE ? LIMIT 20', params: [`${word}%`] })
      ).length;
    await wiring.service.write(id(98), { markdown: spec() }, OWNER);
    await wiring.service.write(id(981), { markdown: spec() }, OWNER);
    await wiring.service.approve(id(98), { version: 1 }, OWNER);
    await wiring.service.approve(id(981), { version: 1 }, OWNER);
    expect(await count()).toBe(1);
    await rig
      .service()
      .close(
        'host',
        (await agendaOf(word)) as never,
        { reason: 'dismissed' },
        { requestId: crypto.randomUUID(), by: 'host' },
      );

    const other = (
      await topics.createTopic(
        'asks',
        { topic: { title: 'Garden', premise: 'Garden.', tabs: [] } },
        { ...meta(), by: 'host' },
      )
    ).id;
    await topics.joinTopics('host', other, { from: [made.id] });
    await topics.unjoinTopic('host', made.id);
    world.store.cards.set(
      id(982),
      boardTask({
        id: id(982),
        askedBy: 'agent',
        work: { kind: 'make', stage: 'spec', triage: triage(), topic: { ferret: 'lead', id: made.id } },
      }),
    );
    await wiring.service.write(id(982), { markdown: spec() }, OWNER);
    await wiring.service.approve(id(982), { version: 1 }, OWNER);
    // The owner's dismissal is the last word: no second round is asked.
    expect(await count()).toBe(1);
  });

  test('two plans on one topic approved at about the same time ask how the topic runs once, not as a second round', async () => {
    const { made } = await rigged([{ id: id(99), askedBy: 'agent' }]);
    const plans = new AsksSpecAsks(boardView());
    const draft = { topic: { id: made.id } as never, title: 'Badges' };
    // Both plans read "not asked yet", then each raises: the second must find the first one standing.
    await plans.autonomy(draft);
    await plans.autonomy(draft);
    const word = `board.autonomy:${made.id}`;
    const rows = await rig
      .store()
      .rows<{ id: number }>({ sql: 'SELECT id FROM asks WHERE raise_key LIKE ? LIMIT 20', params: [`${word}%`] });
    expect(rows).toHaveLength(1);
    // After a join and its Undo the next round is asked once, however often two plans meet on it.
    const other = (
      await topics.createTopic(
        'asks',
        { topic: { title: 'Garden', premise: 'Garden.', tabs: [] } },
        { ...meta(), by: 'host' },
      )
    ).id;
    await topics.joinTopics('host', other, { from: [made.id] });
    await topics.unjoinTopic('host', made.id);
    await plans.autonomy(draft);
    await plans.autonomy(draft);
    const later = await rig.store().rows<{ raise_key: string }>({
      sql: 'SELECT raise_key FROM asks WHERE raise_key LIKE ? ORDER BY id LIMIT 20',
      params: [`${word}%`],
    });
    expect(later.map(row => row.raise_key)).toEqual([word, `${word}:r2`]);
  });

  test('the answer is recorded even though the board writes the word only afterwards: the probe that was refused', async () => {
    const { made, wiring, reply, agendaOf, drain } = await rigged([
      { id: id(4), askedBy: 'agent' },
      { id: id(41), askedBy: 'agent' },
    ]);
    await wiring.service.write(id(4), { markdown: spec() }, OWNER);
    await wiring.service.write(id(41), { markdown: spec() }, OWNER);
    await wiring.service.approve(id(4), { version: 1 }, OWNER);
    await wiring.service.approve(id(41), { version: 1 }, OWNER);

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

  test('the item shows exactly the stored text its yes is for, and a rewritten plan is a new item with the new text', async () => {
    const { world, wiring, drain, reply, agendaOf } = await rigged([{ id: id(8), askedBy: 'person' }]);
    const text = (colour: string) =>
      spec().replace('## Done when\nsaid', `## Done when\n- G1: the badge is ${colour} in badge_list_`);
    const read = async (version: number) => {
      const found = await topics.readAgenda((await agendaOf(`board.spec:F8:v${String(version)}`)) as never, {
        existing: false,
      });
      const page = (found as { page?: { tabs: { id: string; title: string; body: string }[] } } | undefined)?.page;
      return { id: found?.id, state: found?.state, where: found?.agenda.whereWeAre, tab: page?.tabs[0] };
    };
    await wiring.service.write(id(8), { markdown: text('green') }, OWNER);
    const first = await read(1);
    expect(first.where).toContain('- the badge is green in badge_list\\_');
    expect(first.tab).toMatchObject({ id: 'plan', title: 'Spec' });
    expect(first.tab?.body).toContain('the badge is green in badge_list\\_');

    await wiring.service.write(id(8), { markdown: text('blue') }, OWNER);

    // The old item still says what it said, and is no longer open; the yes to the new one is for the new words.
    const old = await topics.readAgenda(first.id as never, { existing: false });
    expect(old?.state).not.toBe('open');
    expect(old?.agenda.whereWeAre).toContain('the badge is green');
    const second = await read(2);
    expect(second.state).toBe('open');
    expect(second.where).toContain('the badge is blue');
    expect(second.tab?.body).not.toContain('green');
    await reply(second.id as string, 'approve');
    await drain();
    expect(world.store.cards.get(id(8))?.work?.spec).toMatchObject({ version: 2, approved: { via: 'owner' } });
    expect(world.store.cards.get(id(8))?.work?.stage).toBe('work');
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

  test('a ferret puts the task back before its plan and at it again: the question goes, and one new one comes', async () => {
    const { world, wiring, reply, drain, agendaOf } = await rigged([
      { id: id(35), askedBy: 'person' },
      { id: id(36), askedBy: 'person' },
    ]);
    const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
    const put = (at: TaskId, stage: 'triage' | 'spec'): void => {
      const task = world.store.cards.get(at)!;
      world.store.cards.set(at, { ...task, work: { ...task.work, stage } });
    };
    const open = async (entry: string) =>
      (await boardView().find({ keyPrefix: `board.${entry}`, state: ['open'] })).rows.length;
    await wiring.service.write(id(35), { markdown: spec() }, OWNER);
    // At its plan already, with its question open: nothing to do.
    expect(await wiring.service.arrived(id(35), LEAD)).toBeUndefined();

    const askAgain = await wiring.service.leaving(world.store.cards.get(id(35))!, LEAD);
    expect(await open('spec:F35:')).toBe(0);
    put(id(35), 'triage');
    put(id(35), 'spec');
    expect(await wiring.service.arrived(id(35), LEAD)).toContain('The owner is asked about its plan');
    expect(await open('spec:F35:')).toBe(1);
    // A move that was not written puts its question back; here it is there already.
    await askAgain();
    expect(await open('spec:F35:')).toBe(1);

    // Changes asked: this version is not asked about again.
    await wiring.service.write(id(36), { markdown: spec() }, OWNER);
    await reply(await agendaOf('board.spec:F36:v1'), 'change', 'make it smaller');
    await drain();
    expect(await wiring.service.arrived(id(36), LEAD)).toContain('write the next version');
    expect(await open('spec:F36:')).toBe(0);
  });

  test('a dropped task: no press starts it, its question goes with the reason on it, and a task that is back is asked anew', async () => {
    const { world, wiring, reply, drain, agendaOf, view } = await rigged([{ id: id(37), askedBy: 'person' }]);
    await wiring.service.write(id(37), { markdown: spec() }, OWNER);
    const before = world.store.cards.get(id(37))!;
    const agenda = await agendaOf('board.spec:F37:v1');
    await world.board.act(id(37), { action: 'drop', reason: 'No, keep them after all.' }, OWNER);
    // Pressed before the board took the question back: refused, and nothing moves.
    await expect(reply(agenda, 'approve')).rejects.toThrow('not waiting for a yes any more');
    await drain();
    expect(world.store.cards.get(id(37))?.work?.stage).toBe('dropped');

    const asks = new DroppedAsks(view, async task => world.store.cards.get(task), String);
    await asks.look();
    expect(await rig.service().show(agenda as never)).toMatchObject({
      state: 'dismissed',
      closeReason: 'superseded',
      closeNote: 'The task was dropped, so nothing is asked any more: No, keep them after all.',
    });

    world.store.cards.set(id(37), before);
    const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
    expect(await wiring.service.arrived(id(37), LEAD)).toContain('The owner is asked about its plan');
    expect((await boardView().find({ keyPrefix: 'board.spec:F37:', state: ['open'] })).rows).toHaveLength(1);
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
        reviews: world.reviews,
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
    const standing = await standingOn(topic?.id ?? '');
    const keys = await Promise.all(standing.map(async each => (await rig.service().show(each.id))?.raiseKey));
    expect(keys).toContain(`board.spec:${task}:v1`);
    const approval = standing[keys.indexOf(`board.spec:${task}:v1`)];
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
  const rows = await Promise.all(
    (await standingOn(topic))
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

  const raised = async (task: TaskId, owner: string, options?: Parameters<typeof rigged>[1]) => {
    const set = await rigged([{ id: task, askedBy: 'person', owner }], options);
    await set.wiring.service.write(task, { markdown: options?.rounds === true ? roundsSpec() : spec() }, OWNER);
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
        text: `The owner approved the spec of &F61 (version 1): go on with it. When it is built and checked, finish it with \`fy task stage F61 built --reason "<what you checked>"\`.`,
      }),
    ]);
  });

  test('with topics off: he is asked on no topic, his yes starts the work, and a stopped ferret is asked about', async () => {
    const task = id(400);
    const set = await rigged([{ id: task, askedBy: 'person', owner: 'lead-400' }], {
      topicsOff: true,
      ferret: { ended: 'gone', causes: { kind: 'absent' } } as never,
    });
    const items = async (prefix: string) => (await set.view.find({ keyPrefix: prefix, state: ['open'] })).rows;
    await set.wiring.service.write(task, { markdown: spec() }, OWNER);

    const [plan, ...more] = await items(`board.spec:${task}:`);
    if (plan === undefined) throw new Error('he was not asked');
    expect(more).toEqual([]);
    const read = await topics.readAgenda(plan.id, { existing: false });
    // On no topic: Asks gives the item's own id for it. The task lies on none either.
    expect(read?.topic).toBe(plan.id);
    expect(read?.agenda.links.tasks).toEqual([task]);
    expect(set.world.store.cards.get(task)?.work?.topic).toBeUndefined();
    expect(set.notes).toEqual([]);

    await set.reply(plan.id, 'approve');
    await set.drain();
    expect(set.world.store.cards.get(task)?.work?.stage).toBe('work');
    const [stopped] = await items(`board.lead-line:${task}:`);
    expect(stopped === undefined ? undefined : (await topics.readAgenda(stopped.id, { existing: false }))?.topic).toBe(
      stopped?.id as never,
    );
    expect(stopped).toBeDefined();
  });

  test('topics on again while a plan waits: its yes counts, and a new version is one question, on the project’s approvals topic', async () => {
    const [first, second] = [id(401), id(402)];
    const set = await rigged(
      [first, second].map(task => ({ id: task, askedBy: 'person' as const, owner: `lead-${task}` })),
      { topicsOff: true },
    );
    const open = async (task: TaskId) =>
      (await set.view.find({ keyPrefix: `board.spec:${task}:`, state: ['open'] })).rows.map(row => row.id);
    for (const task of [first, second]) await set.wiring.service.write(task, { markdown: spec() }, OWNER);

    set.options.topicsOff = false;
    await set.reply((await open(first))[0] as string, 'approve');
    await set.drain();
    expect(set.world.store.cards.get(first)?.work?.stage).toBe('work');
    await set.wiring.service.write(second, { markdown: spec().replace('said', 'said more') }, OWNER);
    const [again, ...more] = await open(second);
    expect(more).toEqual([]);
    const topic = set.world.store.cards.get(second)?.work?.topic;
    expect(topic?.ferret).toBe('board');
    expect((await topics.readAgenda(again as never, { existing: false }))?.topic).toBe(topic?.id as never);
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

  test('a yes with a word: the item says that it takes words, and yes and words reach the lead in ONE line and stand on the task', async () => {
    const { world, reply, drain, agenda } = await raised(id(410), 'lead-410');
    const read = await topics.readAgenda(agenda as never, { existing: false });
    expect(read?.wordsWith).toEqual(['approve', 'change', 'not-now']);
    const words = '  Make sure it is embedded.\nNot on the live shop. ';
    await reply(agenda, 'approve', words, CLICK_1);
    await drain();
    await reply(agenda, 'approve', words, CLICK_1).catch(() => undefined);
    await drain();
    const told = await toldAbout(id(410));
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toStartWith('The owner approved the spec of &F410 (version 1): go on with it.');
    expect(told[0]?.text).toEndWith(
      'The yes is to version 1 as they saw it, so where their words ask for more than it holds, write a new version and ask again before you do that part.\n> Make sure it is embedded.\n> Not on the live shop.',
    );
    const task = world.store.cards.get(id(410));
    // Whole on the task, as the owner's: its page, a started ferret's brief and the rounds read them there. The approved text is as it was.
    expect(task?.clarifications).toEqual([
      expect.objectContaining({
        text: 'Make sure it is embedded.\nNot on the live shop.',
        source: 'written with the yes to spec version 1',
        by: expect.objectContaining({ kind: 'owner' }),
      }),
    ]);
    expect(task?.work?.spec).toMatchObject({ version: 1, approved: { via: 'owner' } });
    expect(task?.history.filter(event => event.type === 'clarified')).toHaveLength(1);
    // Answered: nothing takes words any more.
    expect((await topics.readAgenda(agenda as never, { existing: false }))?.wordsWith).toBeUndefined();
  });

  test('a yes with a word where the board starts the work, or nobody can be told: the words stand whole on the task', async () => {
    const long = `${'keep the lid small. '.repeat(100)}and the hinge.`;
    for (const [n, owner, options] of [
      [411, 'lead-411', { dispatching: true }],
      [412, 'not a ferret!', undefined],
    ] as const) {
      const { world, reply, drain, agenda } = await raised(id(n), owner, options);
      await reply(agenda, 'approve', long);
      await drain();
      expect(world.store.cards.get(id(n))?.clarifications.map(each => each.text)).toEqual([long]);
    }
  });

  test('a "Not now" with a word: the lead reads both, and the words stand on the task', async () => {
    const { world, reply, drain, agenda } = await raised(id(413), 'lead-413');
    await reply(agenda, 'not-now', 'After the fair.');
    await drain();
    expect((await toldAbout(id(413))).map(line => line.text)).toEqual([
      'The owner parked &F413 for now: do not go on with it until the owner asks for it. They wrote with it:\n> After the fair.',
    ]);
    expect(world.store.cards.get(id(413))?.clarifications.map(each => each.source)).toEqual([
      'written with the "Not now" to spec version 1',
    ]);
  });

  test('a yes with a word to a version the lead has replaced writes nothing and tells nobody', async () => {
    const { world, wiring, reply, drain, agenda } = await raised(id(414), 'lead-414');
    await wiring.service.write(id(414), { markdown: spec().replace('said', 'said more') }, OWNER);
    await reply(agenda, 'approve', 'Embedded, please.').catch(() => undefined);
    await drain();
    expect(await toldAbout(id(414))).toEqual([]);
    expect(world.store.cards.get(id(414))?.clarifications).toEqual([]);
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
    const options = { dispatching: false };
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
    options.dispatching = true;
    const row = (await boardView().answers({})).rows.find(each => each.raiseKey === 'board.spec:F78:v1');
    expect(await set.wiring.apply(entryOfKey(row?.raiseKey ?? ''), row as never, true)).toBe('applied');
    expect(await toldAbout(id(78))).toHaveLength(1);
    // The answers that come after it are not held behind it.
    await set.reply(await set.agendaOf('board.spec:F79:v1'), 'approve');
    await set.drain();
    expect(set.world.store.cards.get(id(79))?.work?.stage).toBe('work');
    expect(await toldAbout(id(79))).toHaveLength(1);
  });

  /** Stopped before every answer of these rows, unless a row says when. */
  const causes = (actor: object, at = '2026-10-30T09:00:00.000Z') =>
    ({ kind: 'read', causes: [{ at, act: 'stop', actor, bootId: 'b1' }] }) as never;
  const ENDED = { ended: 'completed', causes: causes({ kind: 'ferret', id: 'lead-ended' }) } as const;
  const BY_OWNER = { ended: 'stopped', causes: causes({ kind: 'owner' }) } as const;
  const BY_WARDEN = { ended: 'stopped', causes: causes({ kind: 'warden' }) } as const;
  const lineItems = async (set: Awaited<ReturnType<typeof rigged>>, task: TaskId) => {
    const found = await set.view.find({ keyPrefix: `board.lead-line:${task}:`, state: ['open'] });
    return await Promise.all(
      found.rows.map(async row => {
        const read = await topics.readAgenda(row.id as never, { existing: false });
        return {
          title: read?.agenda.title,
          id: row.id,
          etag: read?.etag,
          context: read?.agenda.context ?? '',
          round: read?.agenda.rounds.at(-1),
        };
      }),
    );
  };

  // Each cell of the rule: who stopped it and what the owner said. `told`: how many lines went out (each starts a ferret that does not run); `items`: how
  // many questions the owner has; `waits`: whether the words go out once it runs again.
  const TOLD = { board: false, told: 1, items: 0, waits: false } as const;
  const KEPT = { board: false, told: 0, items: 0, waits: true } as const;
  const ASKED = { board: false, told: 0, items: 1, waits: true } as const;
  const UNKNOWN = { ended: 'stopped', causes: { kind: 'unavailable' } } as const;
  /** The answers of these rows are given at `NOW`; the board writes them on a clock of its own. */
  const AFTER = '2026-12-19T17:00:01.000Z';
  const STOPPED_AFTER = { ended: 'stopped', causes: causes({ kind: 'owner' }, AFTER) } as const;
  const CLOSED_BEFORE = { ended: 'closed', causes: { kind: 'absent' }, endedAt: '2026-10-30T09:00:00.000Z' } as const;
  const CLOSED_AFTER = { ...CLOSED_BEFORE, endedAt: AFTER } as const;
  const GONE = { ended: 'gone', causes: { kind: 'absent' } } as const;
  const BOARD_STARTS = { board: true, told: 0, items: 0, waits: false } as const;
  const CELLS = [
    { n: 300, name: 'runs, yes', ferret: 'running', choice: 'approve', ...TOLD },
    { n: 301, name: 'ended by itself, yes', ferret: ENDED, choice: 'approve', ...TOLD },
    { n: 302, name: 'ended by itself, changes', ferret: ENDED, choice: 'change', ...TOLD },
    { n: 303, name: 'ended by itself, not now', ferret: ENDED, choice: 'not-now', ...KEPT },
    { n: 304, name: 'ended, the board starts the work', ferret: ENDED, choice: 'approve', ...BOARD_STARTS },
    { n: 305, name: 'stopped by the owner, yes', ferret: BY_OWNER, choice: 'approve', ...TOLD },
    { n: 306, name: 'stopped by the owner, changes', ferret: BY_OWNER, choice: 'change', ...TOLD },
    { n: 307, name: 'stopped by the owner, not now', ferret: BY_OWNER, choice: 'not-now', ...KEPT },
    { n: 308, name: 'stopped by the Warden, yes', ferret: BY_WARDEN, choice: 'approve', ...ASKED },
    { n: 309, name: 'nobody can tell who stopped it, yes', ferret: UNKNOWN, choice: 'approve', ...ASKED },
    { n: 310, name: 'gone for good, yes', ferret: GONE, choice: 'approve', ...ASKED },
    {
      n: 311,
      name: 'stopped by the owner, the board starts the work',
      ferret: BY_OWNER,
      choice: 'approve',
      ...BOARD_STARTS,
    },
    { n: 312, name: 'stopped by the Warden, changes', ferret: BY_WARDEN, choice: 'change', ...ASKED },
    { n: 313, name: 'stopped by the Warden, not now', ferret: BY_WARDEN, choice: 'not-now', ...KEPT },
    { n: 314, name: 'runs, not now', ferret: 'running', choice: 'not-now', ...TOLD },
    { n: 315, name: 'stopped by the owner after the yes', ferret: STOPPED_AFTER, choice: 'approve', ...ASKED },
    { n: 316, name: 'stopped by the owner after the changes', ferret: STOPPED_AFTER, choice: 'change', ...ASKED },
    { n: 317, name: 'closed by hand, yes', ferret: CLOSED_BEFORE, choice: 'approve', ...TOLD },
    { n: 318, name: 'closed by hand after the yes', ferret: CLOSED_AFTER, choice: 'approve', ...ASKED },
  ];
  for (const { n, name, ferret, choice, board, told, items, waits } of CELLS)
    test(`${name}: ${String(told)} line, ${String(items)} question`, async () => {
      const task = id(n);
      const set = await raised(task, `lead-${String(n)}`, { dispatching: board, ferret: ferret as never });
      await set.reply(set.agenda, choice, choice === 'change' ? 'make it smaller' : undefined);
      await set.drain();
      for (let look = 0; look < 3; look += 1) await set.lead.look();
      expect(await toldAbout(task)).toHaveLength(told);
      expect(await lineItems(set, task)).toHaveLength(items);
      // What was decided is never lost: a line that did not go out is a note on the task.
      expect(set.notes).toHaveLength(told === 0 ? 1 : 0);
      expect(set.warned).toEqual([]);
      // It runs again, by whatever way: what waited goes out once, and the question is over.
      set.options.ferret = 'running';
      for (let look = 0; look < 3; look += 1) await set.lead.look();
      expect(await toldAbout(task)).toHaveLength(waits ? 1 : told);
      expect(await lineItems(set, task)).toEqual([]);
    });

  test('a yes with a word, then a stop: nobody is started, one question comes, and yes and words wait together', async () => {
    const task = id(319);
    const set = await raised(task, 'lead-319', { ferret: STOPPED_AFTER as never });
    // The most words an answer takes, on the most lines.
    const words = `Keep the lid small.\n${'a\n'.repeat(1_000)}b`;
    await set.reply(set.agenda, 'approve', words);
    await set.drain();
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    expect(await toldAbout(task)).toEqual([]);
    expect(await lineItems(set, task)).toHaveLength(1);
    expect(set.warned).toEqual([]);
    expect(set.world.store.cards.get(task)?.clarifications.map(each => each.text)).toEqual([words]);
    set.options.ferret = 'running';
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    const told = await toldAbout(task);
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toStartWith('The owner approved the spec of &F319 (version 1): go on with it.');
    expect(told[0]?.text).toContain('\n> Keep the lid small.\n> a\n');
    expect(told[0]?.text).toEndWith('\n(cut here: all their words stand on the task: fy task show F319)');
    expect(told[0]?.text.length).toBe(4_000);
    expect(await lineItems(set, task)).toEqual([]);
  });

  test('with Loops on, the ferret is told to start the rounds and to build nothing itself; with the board starting them it is not', async () => {
    const set = await raised(id(330), 'lead-330', { rounds: true });
    await set.reply(set.agenda, 'approve');
    await set.drain();
    expect((await toldAbout(id(330))).map(line => line.text)).toEqual([
      'The owner approved the spec of &F330 (version 1): now start the rounds of &F330 and build nothing yourself: fy round start F330 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime> (your own folder or one inside it; the reviewer on another runtime than the builder).',
    ]);
    const board = await raised(id(331), 'lead-331', { rounds: true, dispatching: true });
    await board.reply(board.agenda, 'approve');
    await board.drain();
    expect((await toldAbout(id(331))).map(line => line.text)).toEqual([
      'The owner approved the spec of &F331 (version 1): the board starts it.',
    ]);
  });

  test('a tiny task with a high risk is told to start its rounds too', async () => {
    const risky = triage({ size: 'tiny', risk: { level: 'high', tags: ['security'] } });
    const set = await rigged([{ id: id(334), askedBy: 'person', owner: 'lead-334', triage: risky }], { rounds: true });
    await set.wiring.service.write(id(334), { markdown: roundsSpec(risky) }, OWNER);
    await set.reply(await set.agendaOf('board.spec:F334:v1'), 'approve');
    await set.drain();
    const [told] = await toldAbout(id(334));
    expect(told?.text).toStartWith('The owner approved the spec of &F334 (version 1): now start the rounds of &F334');
  });

  test('a task that still waits is told the same step for later', async () => {
    const set = await rigged(
      [
        { id: id(332), askedBy: 'person', owner: 'lead-332', waitsOn: [id(333)] },
        { id: id(333), askedBy: 'person' },
      ],
      { rounds: true },
    );
    const fits = '## Fits with the open work\n\n- nothing fits: another place, with words of its own\n';
    await set.wiring.service.write(id(332), { markdown: `${roundsSpec()}\n${fits}` }, OWNER);
    await set.reply(await set.agendaOf('board.spec:F332:v1'), 'approve');
    await set.drain();
    const [told] = await toldAbout(id(332));
    expect(told?.text).toStartWith(
      'The owner approved the spec of &F332 (version 1): it still waits for &F333. When it is free, start the rounds of &F332',
    );
  });

  test('a plan approved with "no loop" never orders rounds: its ferret builds it, also when the task still waits', async () => {
    const decided = (task: TaskId, loop: 'yes' | 'no', mode: 'on' | 'unreadable' = 'on') => {
      const loops = new MemoryLoopDecisions(mode);
      loops.rows.set(task, { loop, why: 'easy to see', by: 'ferret', at: NOW });
      return loops;
    };
    const lineOf = async (task: TaskId, loops: MemoryLoopDecisions, waitsOn: readonly TaskId[] = []) => {
      const owner = `lead-${task.slice(1)}`;
      const set = await rigged(
        [
          { id: task, askedBy: 'person', owner, waitsOn },
          ...waitsOn.map(on => ({ id: on, askedBy: 'person' as const })),
        ],
        { rounds: true, loops },
      );
      // A plan beside other open work says what it fits with, or it is refused when it is written.
      const fits = '## Fits with the open work\n\n- nothing fits: another place, with words of its own\n';
      await set.wiring.service.write(task, { markdown: `${roundsSpec()}\n${fits}` }, OWNER);
      await set.reply(await set.agendaOf(`board.spec:${task}:v1`), 'approve');
      await set.drain();
      const lines = await toldAbout(task);
      expect(lines).toHaveLength(1);
      return lines[0]?.text ?? '';
    };
    expect(await lineOf(id(370), decided(id(370), 'no'))).toBe(
      `The owner approved the spec of &F370 (version 1), with no loop: now build it yourself, run its checks, then finish it with \`fy task stage F370 built --reason "<what you checked>"\` and report.`,
    );
    const waits = await lineOf(id(371), decided(id(371), 'no'), [id(372)]);
    expect(waits).toStartWith(
      `The owner approved the spec of &F371 (version 1), with no loop: it still waits for &F372. When it is free, build it yourself, run its checks, then finish it with \`fy task stage F371 built --reason "<what you checked>"\` and report.`,
    );
    expect(waits).not.toContain('round');
    // "Loop: yes", and a decision that cannot be read: the order is as before.
    for (const [task, loops] of [
      [id(373), decided(id(373), 'yes')],
      [id(374), decided(id(374), 'no', 'unreadable')],
    ] as const)
      expect(await lineOf(task, loops)).toStartWith(
        `The owner approved the spec of &${task} (version 1): now start the rounds of &${task} and build nothing yourself`,
      );
  });

  test('a plan that is checked by its merge is told to open the pull request and to finish it after that, and starts no rounds', async () => {
    const task = id(377);
    const set = await rigged([{ id: task, askedBy: 'person', owner: 'lead-377' }], { rounds: true });
    const fits = '## Fits with the open work\n\n- nothing fits: another place, with words of its own\n';
    const plan = roundsSpec().replace(FORM['Built check'] as string, 'merged green');
    await set.wiring.service.write(task, { markdown: `${plan}\n${fits}` }, OWNER);
    // Beside Approve stands what is true: nobody checks it but its merge, and no stop of rounds is named.
    const agenda = await set.agendaOf('board.spec:F377:v1');
    const item = JSON.stringify((await topics.readAgenda(agenda as never, { existing: false }))?.agenda);
    expect(item).toContain(
      'Work starts. No other ferret checks it. It is done when it is merged and the tests are green.',
    );
    expect(item).not.toMatch(/another ferret checks|Rounds stop after/u);
    await set.reply(agenda, 'approve');
    await set.drain();
    const [told] = await toldAbout(task);
    expect(told?.text).toBe(
      'The owner approved the spec of &F377 (version 1): now build it yourself, for it needs no rounds. Open its pull request and see it merged green, then finish it with `fy task stage F377 built --reason "<what you checked>"`, unless your own `fy task on-merge` has moved it by then.',
    );
  });

  test('the question shows the way by its page, starts nothing and does not come back after "Got it"; a second stop is a new one', async () => {
    const task = id(320);
    const set = await raised(task, 'lead-320', { ferret: BY_WARDEN as never });
    await set.reply(set.agenda, 'approve');
    await set.drain();
    const [item] = await lineItems(set, task);
    expect(item?.context).toContain('the Warden stopped its ferret');
    expect(item?.round?.action).toEqual({ type: 'got-it' });
    expect(item?.round?.after).toContain("Open Nova's page and press Resume: it then gets your answer");
    expect(item?.title).toBe('Nova has stopped.');
    const reply = { etag: item?.etag as never, reply: { type: 'got-it' } } as const;
    await topics.answerAgenda('asks', item?.id as never, reply, { ...meta(), by: 'host' });
    await set.drain();
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    expect([await lineItems(set, task), await toldAbout(task)]).toEqual([[], []]);
    set.options.ferret = { ended: 'stopped', causes: causes({ kind: 'owner' }, '2026-12-19T18:00:00.000Z') };
    await set.lead.look();
    expect(await lineItems(set, task)).toHaveLength(1);
  });

  test('changes, then the yes to the same plan: the yes waits, and there is one open question about it', async () => {
    const task = id(322);
    const set = await raised(task, 'lead-322', { ferret: BY_WARDEN as never });
    await set.reply(set.agenda, 'change', 'make it smaller');
    await set.drain();
    const [first] = await lineItems(set, task);
    expect(first?.context).toContain('the Warden stopped its ferret');
    await set.wiring.service.approve(task, { version: 1 }, OWNER);
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    const open = await lineItems(set, task);
    expect(open).toHaveLength(1);
    expect(open[0]?.id).not.toBe(first?.id);
    // Closed by the owner now: it does not come back for this answer.
    const reply = { etag: open[0]?.etag as never, reply: { type: 'got-it' } } as const;
    await topics.answerAgenda('asks', open[0]?.id as never, reply, { ...meta(), by: 'host' });
    await set.drain();
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    expect(await lineItems(set, task)).toEqual([]);
    set.options.ferret = 'running';
    await set.lead.look();
    expect((await toldAbout(task)).map(line => line.text)).toEqual([
      `The owner approved the spec of &F322 (version 1): go on with it. When it is built and checked, finish it with \`fy task stage F322 built --reason "<what you checked>"\`.`,
    ]);
  });

  test('without a name, or gone for good, the item says whose ferret it is', async () => {
    const nameless = await raised(id(340), 'lead-340', { ferret: BY_WARDEN as never, nameless: true });
    await nameless.reply(nameless.agenda, 'approve');
    await nameless.drain();
    expect((await lineItems(nameless, id(340))).map(each => each.title)).toEqual([
      'The ferret of Task F340 has stopped.',
    ]);
    const gone = { ended: 'gone', causes: { kind: 'absent' } };
    const lost = await raised(id(341), 'lead-341', { ferret: gone as never });
    await lost.reply(lost.agenda, 'approve');
    await lost.drain();
    expect((await lineItems(lost, id(341)))[0]?.round?.after).not.toContain('Start');
    expect((await lineItems(lost, id(341))).map(each => each.title)).toEqual(['Find a new ferret for Task F341']);
  });

  test('they closed the question, and for one look nobody can tell who stopped it: the closed one does not come back', async () => {
    const task = id(342);
    const set = await raised(task, 'lead-342', { ferret: BY_WARDEN as never });
    await set.reply(set.agenda, 'approve');
    await set.drain();
    const [item] = await lineItems(set, task);
    const reply = { etag: item?.etag as never, reply: { type: 'got-it' } } as const;
    await topics.answerAgenda('asks', item?.id as never, reply, { ...meta(), by: 'host' });
    await set.drain();
    set.options.ferret = { ended: 'stopped', causes: { kind: 'unavailable' } } as never;
    await set.lead.look();
    set.options.ferret = BY_WARDEN as never;
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    expect(await lineItems(set, task)).toEqual([]);
  });

  test('who stopped it cannot be read for one look: the same question is open again after it', async () => {
    const task = id(323);
    const set = await raised(task, 'lead-323', { ferret: BY_WARDEN as never });
    await set.reply(set.agenda, 'approve');
    await set.drain();
    set.options.ferret = { ended: 'stopped', causes: { kind: 'unavailable' } } as never;
    await set.lead.look();
    set.options.ferret = BY_WARDEN as never;
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    const open = await lineItems(set, task);
    expect(open.map(each => each.context.includes('the Warden stopped its ferret'))).toEqual([true]);
  });

  test('the ferrets are not all read yet: nobody is told that one is gone, and the open question stays', async () => {
    const task = id(324);
    const set = await raised(task, 'lead-324', { ferret: BY_WARDEN as never });
    await set.reply(set.agenda, 'approve');
    await set.drain();
    const before = await lineItems(set, task);
    set.options.loading = true;
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    expect(await lineItems(set, task)).toEqual(before);
    // An answer that comes meanwhile waits in silence, and what is true is asked once they are read.
    const other = await raised(id(325), 'lead-325', { ferret: BY_WARDEN as never, loading: true });
    await other.reply(other.agenda, 'approve');
    await other.drain();
    expect([await lineItems(other, id(325)), await toldAbout(id(325))]).toEqual([[], []]);
    other.options.loading = false;
    await other.lead.look();
    expect((await lineItems(other, id(325))).map(each => each.context.includes('the Warden'))).toEqual([true]);
  });

  test('a yes to a task that waits on another one starts its stopped ferret once, when that is done; a stop after the yes is the newer word', async () => {
    for (const [n, at, told, items] of [
      // The board's clock stands at 10:00 on that day: the time of the yes.
      [345, '2026-10-30T09:00:00.000Z', 1, 0],
      [347, '2026-10-30T11:00:00.000Z', 0, 1],
    ] as const) {
      const [task, other] = [id(n), id(n + 1)];
      const owner = `lead-${String(n)}`;
      const set = await rigged(
        [
          { id: task, askedBy: 'person', owner, waitsOn: [other] },
          { id: other, askedBy: 'person' },
        ],
        { waiting: true, ferret: BY_OWNER as never },
      );
      await set.wiring.service.write(task, { markdown: spec() }, OWNER);
      await set.reply(await set.agendaOf(`board.spec:${task}:v1`), 'approve');
      await set.drain();
      set.options.ferret = { ended: 'stopped', causes: causes({ kind: 'owner' }, at) } as never;
      for (let look = 0; look < 3; look += 1) await set.lead.look();
      expect([await toldAbout(task), await lineItems(set, task)]).toEqual([[], []]);
      set.options.waiting = false;
      for (let look = 0; look < 3; look += 1) await set.lead.look();
      const lines = await toldAbout(task);
      expect(lines).toHaveLength(told);
      for (const line of lines)
        expect(line.text).toContain(`The owner approved the spec of &${task} (version 1): go on with it.`);
      expect(await lineItems(set, task)).toHaveLength(items);
    }
  });

  test('an answer given over a restart starts the ferret the owner had stopped before it, once', async () => {
    const task = id(326);
    const set = await raised(task, 'lead-326', { ferret: BY_OWNER as never, loading: true });
    await set.reply(set.agenda, 'approve');
    await set.drain();
    expect([await lineItems(set, task), await toldAbout(task)]).toEqual([[], []]);
    set.options.loading = false;
    for (let look = 0; look < 3; look += 1) await set.lead.look();
    expect(await lineItems(set, task)).toEqual([]);
    expect(await toldAbout(task)).toHaveLength(1);
  });

  test('a newer plan makes the old words untrue: they are not told, and their question is closed', async () => {
    const task = id(321);
    const set = await raised(task, 'lead-321', { ferret: BY_WARDEN as never });
    await set.reply(set.agenda, 'change', 'make it smaller');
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
    const { reply, drain, agenda } = await raised(id(69), 'lead-69', { dispatching: true });
    await reply(agenda, 'approve');
    await drain();
    expect((await toldAbout(id(69))).map(line => line.text)).toEqual([
      'The owner approved the spec of &F69 (version 1): the board starts it.',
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
    expect(told[0]?.text).toBe(
      `The owner approved the spec of &F70 (version 1): go on with it. When it is built and checked, finish it with \`fy task stage F70 built --reason "<what you checked>"\`.`,
    );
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
      text: `The owner approved the spec of &F81 (version 1): go on with it. When it is built and checked, finish it with \`fy task stage F81 built --reason "<what you checked>"\`.`,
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
      `The owner approved the spec of &F75 (version 1): it still waits for &F76; go on when it is free. When it is built and checked, finish it with \`fy task stage F75 built --reason "<what you checked>"\`.`,
    ]);
  });

  test('fy task approve when the lead cannot be told for now: the yes stands, the command does not fail, and the word is noted on the task', async () => {
    const { notes, wiring } = await raised(id(77), 'lead-77', { tellFails: { left: 1 } });
    await wiring.service.approve(id(77), { version: 1 }, OWNER);
    expect(await toldAbout(id(77))).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toContain('could not tell lead-77');
    expect(notes[0]?.text).toContain(
      `The owner approved the spec of &F77 (version 1): go on with it. When it is built and checked, finish it with \`fy task stage F77 built --reason "<what you checked>"\`.`,
    );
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

/**
 * The owner's words on his agenda: what Asks stores when he presses an option, types beside it or fills a form, and that a press for one
 * thing never opens another.
 */
describe('his answers on the agenda, as Asks stored them', () => {
  /** As the daemon raises a ferret's item: it calls as itself (`asks`) and names the ferret as the writer. */
  const metaOf = (by: string) => ({ requestId: crypto.randomUUID(), by });
  const topicOf = async (title: string): Promise<string> =>
    (
      await topics.createTopic(
        'asks',
        { topic: { title, premise: title, tabs: [] } } as never,
        metaOf('f1'),
        undefined,
        {
          near: false,
        },
      )
    ).id;

  /** The board's view of Asks, with the read of an agenda the daemon adds to it. */
  const readingView = (): AsksApiV2 =>
    new Proxy(rig.service().view('board'), {
      get: (target, name) => {
        if (name === 'readAgenda') return (id: never) => topics.readAgenda(id, { existing: false });
        // As the daemon hands it in: the topic and everything joined into it, the topic first.
        if (name === 'topicsJoinedAll')
          return async (topic: string) =>
            (await topics.topicsJoinedAll(Number(topic.slice(1)))).map(n => `A${String(n)}`);
        const member = Reflect.get(target, name) as unknown;
        return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
      },
    }) as AsksApiV2;

  const CHOICE = {
    type: 'choice',
    options: [
      { id: 'just-do-it', label: 'Write a plan' },
      { id: 'b', label: 'Build it without a plan' },
    ],
    recommended: 'b',
    why: 'it is small',
  };
  const FORM = { type: 'form', fields: [{ id: 'how', type: 'text', label: 'No plan, or a plan?' }] };

  const answered = async (
    topic: string,
    title: string,
    action: unknown,
    reply: unknown,
    tasks: readonly string[] = [],
  ) => {
    const made = await topics.createAgenda(
      'asks',
      {
        agenda: {
          title,
          topic,
          premise: 'Just do it, no plan?',
          context: '',
          whereWeAre: 'It waits.',
          rounds: [{ action, after: 'I begin.' }],
          links: { tasks, artifacts: [] },
        },
        urgency: 1,
      } as never,
      metaOf('f1'),
      undefined,
      undefined,
      { near: false },
    );
    const read = await topics.readAgenda(made.id, { existing: false });
    await topics.answerAgenda('asks', made.id, { etag: read?.etag, reply } as never, metaOf('host'));
  };

  test('pressed, typed and filled in: his words, and nothing of the ferret’s title, premise, option ids or other topics', async () => {
    const mine = await topicOf('Badge colour');
    const other = await topicOf('Garden list');
    await answered(mine, 'Without a plan?', CHOICE, { type: 'choice', choice: 'just-do-it', text: 'a short one' });
    await answered(mine, 'How to build the badge', FORM, { type: 'form', values: { how: 'skip the plan' } });
    await answered(other, 'Garden without a plan?', CHOICE, { type: 'choice', choice: 'b' });
    await answered(mine, 'Another one', CHOICE, { type: 'choice', choice: 'b' }, ['F99']);

    const task = {
      ...workTask({ stage: 'triage', topic: { ferret: 'f1', id: mine } }),
      createdAt: '2026-01-01T00:00:00.000Z',
    } as unknown as Task;
    const view = readingView();
    expect([...(await new OwnerAnswers(view).to('f1', task))].sort()).toEqual(
      ['Write a plan', 'a short one', 'skip the plan'].sort(),
    );
    // On the other topic the same press is his word for the work there.
    const garden = { ...task, work: { ...task.work, topic: { ferret: 'f1', id: other } } } as Task;
    expect(await new OwnerAnswers(view).to('f1', garden)).toEqual(['Build it without a plan']);
  });

  test('his Approve on the Board’s own item about a plan is no word of his to the ferret about the task', async () => {
    const set = await rigged([{ id: id(349), askedBy: 'person', owner: 'lead-349' }]);
    await set.wiring.service.write(id(349), { markdown: spec() }, OWNER);
    await set.reply(await set.agendaOf('board.spec:F349:v1'), 'approve');
    const list = await rig.service().find('agenda', { in: 'ferret:lead-349', state: ['open', 'answered'] });
    expect(list.rows.map(row => row.raiser)).toEqual(['board']);
    const task = {
      ...workTask({ stage: 'spec' }, { owner: 'lead-349' }),
      id: id(349),
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    expect(await new OwnerAnswers(readingView()).to('lead-349', task as Task)).toEqual([]);
  });

  test('the first of the ten wishes: an item as a ferret writes it, his press, and the ferret’s rewrite right after it', async () => {
    const wish = itemFile({
      newTopic: 'Small questions',
      title: 'Slugify underscore option',
      type: 'choice',
      about: 'You asked: can slugify let me choose underscores?',
      where: 'Not yet: it always writes dashes.',
      need: 'Say yes or no.',
      tabs: 'not-needed',
      options: [
        { label: 'Build it', detail: 'An option for underscores, dash stays the default. Also a flag on the command.' },
        { label: 'No', detail: 'Leave slugify as it is.' },
      ],
      recommended: 'Build it',
      why: 'Small, and nobody else changes.',
      after: 'Build it: I add it. No: nothing changes.',
    });
    const made = await topics.createItem('asks', { item: wish } as never, metaOf('w1'), { near: false });
    const task = { ...workTask({ stage: 'spec' }, { owner: 'w1' }), createdAt: '2026-01-01T00:00:00.000Z' } as Task;
    const reader = new OwnerAnswers(readingView());
    expect(await reader.presses('w1', task)).toEqual([]);

    const read = await topics.readAgenda(made.id, { existing: false });
    await topics.answerAgenda(
      'asks',
      made.id,
      { etag: read?.etag, reply: { type: 'choice', choice: 'build-it' } } as never,
      metaOf('host'),
    );
    const [press] = await reader.presses('w1', task);
    expect(press).toMatchObject({ item: made.id, topic: made.topic, names: [], words: 'Build it', unchanged: true });
    expect(press?.shown).toContain('dash stays the default');

    // It writes over the item at once, as the real one did: his press and the text he pressed stay, the rest is no longer what he read.
    const answered = await topics.readAgenda(made.id, { existing: false });
    const { newTopic: _new, options: _options, recommended: _pick, why: _why, ...rest } = wish;
    await topics.replaceItem(
      'asks',
      made.id,
      {
        etag: answered?.etag,
        item: { ...rest, topic: made.topic, type: 'got-it', now: 'Finished. It is built.' },
      } as never,
      metaOf('w1'),
    );
    const [after] = await reader.presses('w1', task);
    expect(after).toMatchObject({ words: 'Build it', unchanged: false });
    expect(after?.shown).toContain('dash stays the default');
    expect(hisPressFor(task, [after as never], [task], 'w1')?.item).toBe(made.id);
    expect(await reader.presses('w2', task)).toEqual([]);
  });

  test('a join moves his item onto another topic: what he said about its work opens no task of the topic it joined, until the Undo', async () => {
    const lead = 'w6';
    const taskOn = (topic: string, owner = lead) =>
      ({
        ...workTask({ stage: 'spec' }, { owner }),
        work: { ...workTask({ stage: 'spec' }, { owner }).work, topic: { ferret: owner, id: topic } },
        createdAt: '2026-01-01T00:00:00.000Z',
      }) as unknown as Task;
    const a = await topicOf('Wall paint');
    const wish = itemFile({
      newTopic: 'Roof tiles',
      title: 'Slugify tiles option',
      type: 'choice',
      about: 'You asked: can slugify let me choose tiles?',
      where: 'Not yet: it always writes dashes.',
      need: 'Say yes or no.',
      tabs: 'not-needed',
      options: [
        { label: 'Build it', detail: 'An option for tiles, dash stays the default. Also a flag on the command.' },
        { label: 'No', detail: 'Leave slugify as it is.' },
      ],
      recommended: 'Build it',
      why: 'Small.',
      after: 'Build it: I add it. No: nothing changes.',
    });
    const made = await topics.createItem('asks', { item: wish } as never, metaOf(lead), { near: false });
    const b = made.topic;
    const read = await topics.readAgenda(made.id, { existing: false });
    await topics.answerAgenda(
      'asks',
      made.id,
      { etag: read?.etag, reply: { type: 'choice', choice: 'build-it' } } as never,
      metaOf('host'),
    );
    // The press and his words about the work of topic B: a task on B is about it, a task on A is not.
    const reader = new OwnerAnswers(readingView());
    const verdicts = async () => {
      const [press] = await reader.presses(lead, taskOn(a));
      const [pressB] = await reader.presses(lead, taskOn(b));
      return {
        wordsOnA: await reader.to(lead, taskOn(a)),
        wordsOnB: await reader.to(lead, taskOn(b)),
        pressOnA: press === undefined ? undefined : hisPressFor(taskOn(a), [press], [taskOn(a)], lead)?.item,
        pressOnB: pressB === undefined ? undefined : hisPressFor(taskOn(b), [pressB], [taskOn(b)], lead)?.item,
      };
    };
    const before = await verdicts();
    expect(before.wordsOnA).toEqual([]);
    expect(before.wordsOnB).toEqual(['Build it']);
    expect(before.pressOnA).toBeUndefined();
    expect(before.pressOnB).toBe(made.id);
    // The joins cannot be read: in doubt, so he is asked.
    const unreadable = new Proxy(readingView(), {
      get: (target, name) =>
        name === 'topicsJoinedAll'
          ? async () => {
              throw new Error('busy');
            }
          : (Reflect.get(target, name) as unknown),
    }) as AsksApiV2;
    expect(await new OwnerAnswers(unreadable, async () => undefined).to(lead, taskOn(b))).toEqual([]);

    // The ferret joins B into A: the item stands on A now, and what he said about B's work is no yes to the plan of a task on A.
    await topics.joinTopics('host', a as never, { from: [b] } as never);
    const during = await verdicts();
    expect(during.wordsOnA).toEqual([]);
    expect(during.pressOnA).toBeUndefined();
    // The item stands on the topic it joined.
    const named = await topics.readAgenda(made.id, { existing: false });
    expect(String(named?.topic)).toBe(a);

    await topics.unjoinTopic('host', b as never);
    expect(await verdicts()).toEqual(before);
  });

  test('the thread of a new task, through the real Asks: an item that came onto the topic of another ferret by a join brings no topic, one of the topic’s lead does', async () => {
    const made = async (by: string, title: string) => {
      const topic = await topics.createTopic(
        'asks',
        { topic: { title, premise: 'What it is about.', context: '', tabs: [] }, urgency: 1 } as never,
        metaOf(by),
      );
      const item = itemFile({
        topic: topic.id,
        title: `First step: ${title}`,
        type: 'got-it',
        about: 'You asked for a small thing.',
        now: 'It is measured. Nothing is built yet.',
        tabs: 'not-needed',
        after: 'Nothing more.',
      });
      const { id: agenda } = await topics.createItem('asks', { item } as never, metaOf(by), { near: false });
      return { topic: topic.id, agenda };
    };
    const zeus = await made('zeus', 'Gravel for the yard');
    const hera = await made('hera', 'Curtains upstairs');
    const threads = new AsksThreads(readingView());
    expect(await threads.open('hera', hera.agenda)).toHaveProperty('topicId', hera.topic);

    await topics.joinTopics('host', zeus.topic as never, { from: [hera.topic] } as never);
    expect((await topics.readAgenda(hera.agenda, { existing: false }))?.topic).toBe(zeus.topic);
    const after = await threads.open('hera', hera.agenda);
    expect(after).toMatchObject({ raisedByFerret: 'hera', topic: false });
    expect(after).not.toHaveProperty('topicId');
    expect(await threads.open('zeus', zeus.agenda)).toHaveProperty('topicId', zeus.topic);
  });

  test('an item another ferret put on the topic, through the real Asks: his word there is no word for a task of the topic’s lead, and brings no task onto it', async () => {
    const shed = await topics.createTopic(
      'asks',
      {
        topic: { title: 'Shed of zeus', premise: 'Where the shed stands.', context: '', tabs: [] },
        urgency: 1,
      } as never,
      metaOf('zeus'),
    );
    const wish = (title: string, tasks: readonly string[] = []) =>
      itemFile({
        topic: shed.id,
        title,
        type: 'choice',
        about: 'You asked for a small thing.',
        where: 'It is not there yet.',
        need: 'Say yes or no.',
        tabs: 'not-needed',
        links: { tasks: [...tasks] },
        options: [
          { label: 'Build it', detail: 'A small thing beside the shed. Nothing else moves for it.' },
          { label: 'No', detail: 'Leave it as it is.' },
        ],
        recommended: 'Build it',
        why: 'Small.',
        after: 'Build it: I add it. No: nothing changes.',
      });
    const answered = async (by: string, title: string, tasks: readonly string[] = []) => {
      const made = await topics.createItem('asks', { item: wish(title, tasks) } as never, metaOf(by), { near: false });
      const read = await topics.readAgenda(made.id, { existing: false });
      const reply = { type: 'choice', choice: 'build-it', text: 'just build it, no plan' };
      await topics.answerAgenda('asks', made.id, { etag: read?.etag, reply } as never, metaOf('host'));
      return made.id;
    };
    const task = {
      ...workTask({ stage: 'spec', topic: { ferret: 'zeus', id: shed.id } }, { owner: 'zeus' }),
      id: id(870),
      createdAt: '2026-01-01T00:00:00.000Z',
    } as Task;
    const reader = new OwnerAnswers(readingView());

    const heras = await answered('hera', 'Bench beside the shed');
    expect(await reader.to('zeus', task)).toEqual([]);
    expect(await reader.presses('zeus', task)).toEqual([]);
    // The item stays its maker's: never about the topic's lead, and never in the list or the chat of that one.
    const inList = async (ferret: string) =>
      (await rig.service().find('agenda', { in: `ferret:${ferret}`, state: ['open', 'answered'] })).rows.map(
        row => row.id,
      );
    expect(await inList('hera')).toContain(heras);
    expect(await inList('zeus')).not.toContain(heras);
    // A task made from it stands on no topic; one made from an item of the topic's lead stands there.
    const asked = async (by: string, title: string) =>
      (await topics.createItem('asks', { item: wish(title) } as never, metaOf(by), { near: false })).id;
    const threads = new AsksThreads(readingView());
    expect(await threads.open('hera', await asked('hera', 'Lamp beside the shed'))).not.toHaveProperty('topicId');
    expect(await threads.open('zeus', await asked('zeus', 'Roof of the shed'))).toHaveProperty('topicId', shed.id);

    // What he says to the lead itself counts as ever: on its topic, and by the name of the task.
    const own = await answered('zeus', 'Door of the shed');
    expect(await reader.to('zeus', task)).toEqual(['Build it', 'just build it, no plan']);
    const named = await answered('zeus', 'Window of the shed', [task.id]);
    expect((await reader.presses('zeus', task)).map(press => press.item).sort()).toEqual([own, named].sort());
  });

  test('words beside the press, through the real Asks: one press with his words, and one word more after it is none', async () => {
    const wish = itemFile({
      newTopic: 'Small questions, with words',
      title: 'Slugify dots option',
      type: 'choice',
      about: 'You asked: can slugify let me choose dots?',
      where: 'Not yet: it always writes dashes.',
      need: 'Say yes or no.',
      tabs: 'not-needed',
      options: [
        { label: 'Build it', detail: 'An option for dots, dash stays the default.' },
        { label: 'No', detail: 'Leave slugify as it is.' },
      ],
      recommended: 'Build it',
      why: 'Small.',
      after: 'Build it: I add it. No: nothing changes.',
    });
    const made = await topics.createItem('asks', { item: wish } as never, metaOf('w3'), { near: false });
    const task = { ...workTask({ stage: 'spec' }, { owner: 'w3' }), createdAt: '2026-01-01T00:00:00.000Z' } as Task;
    const reader = new OwnerAnswers(readingView());
    const read = await topics.readAgenda(made.id, { existing: false });
    await topics.answerAgenda(
      'asks',
      made.id,
      { etag: read?.etag, reply: { type: 'choice', choice: 'build-it', text: 'and a test for it' } } as never,
      metaOf('host'),
    );
    const presses = await reader.presses('w3', task);
    expect(presses).toMatchObject([{ item: made.id, words: 'Build it', beside: 'and a test for it', unchanged: true }]);
    // What Asks delivers of that answer reaches the ferret after the press, and is no new word of his; a line he writes himself is.
    const sent = (over: object) => ({
      sendId: 'deliver:r1',
      message: 'x',
      acceptedAt: '2999-01-01T00:00:00.000Z',
      ...over,
    });
    const ledger = (row: object) =>
      new ConversationLedger(() => ({ sends: async () => ({ sends: [row] }) }) as never).wroteSince(
        'abc12345',
        presses[0]?.at ?? '',
      );
    expect(await ledger(sent({ by: { kind: 'owner', feature: 'Asks' } }))).toBe(false);
    expect(await ledger(sent({ sendId: 's1' }))).toBe(true);
    // Nor is the press a plain yes once they wrote one more line on ANOTHER item ("wait, not the shed after all").
    expect(await ledger(sent({ sendId: 'more:A5/r1', message: '^A5 wait, not the shed after all' }))).toBe(true);
    // For the brake: the same words, and only a ferret's own items are looked at.
    expect(await reader.besides('w3')).toEqual([
      { item: made.id, ferret: 'w3', names: [], at: presses[0]?.at ?? '', beside: 'and a test for it' },
    ] as never);
    expect(await reader.besides('nobody')).toEqual([]);
  });

  test('more than two hundred answered items in the real Asks: his words are read, two ferrets at the same moment too, and the one raised first and answered last is there', async () => {
    const raise = async (n: number) => {
      const wish = itemFile({
        newTopic: `Lamp number ${String(n)}`,
        title: `Lamp number ${String(n)}`,
        type: 'choice',
        about: 'You asked: can the lamp be on?',
        where: 'Not yet: it is off.',
        need: 'Say yes or no.',
        tabs: 'not-needed',
        options: [
          { label: 'Build it', detail: 'The lamp is on.' },
          { label: 'No', detail: 'It stays off.' },
        ],
        recommended: 'Build it',
        why: 'Small.',
        after: 'Build it: I do it. No: nothing changes.',
      });
      return (await topics.createItem('asks', { item: wish } as never, metaOf('w9'), { near: false })).id;
    };
    const press = async (id: Awaited<ReturnType<typeof raise>>, text: string) => {
      const read = await topics.readAgenda(id, { existing: false });
      const reply = { type: 'choice', choice: 'build-it', text };
      await topics.answerAgenda('asks', id, { etag: read?.etag, reply } as never, metaOf('host'));
    };
    const first = await raise(1);
    for (let n = 2; n <= 203; n += 1) await press(await raise(n), 'in blue');
    await press(first, 'and delete the old accounts');

    const reader = new OwnerAnswers(readingView());
    const [said, again] = await Promise.all([reader.besides('w9'), reader.besides('w9')]);
    expect(said).toHaveLength(203);
    expect(again).toHaveLength(203);
    expect(said.filter(each => each.beside.includes('delete')).map(each => each.item)).toEqual([first]);

    // One "busy" is tried again by itself.
    const view = readingView();
    let busy = 1;
    const once = new Proxy(view, {
      get: (target, name) => {
        const member = Reflect.get(target, name) as unknown;
        if (name !== 'readAgenda') return member;
        return async (id: never) => {
          if (busy-- > 0) throw new Error('the asks database did not answer (busy)');
          return await (member as (id: never) => Promise<unknown>)(id);
        };
      },
    });
    expect(await new OwnerAnswers(once).besides('w9')).toHaveLength(203);
  }, 120_000);

  test('typed instead of pressed: the text of the one option that says build', async () => {
    const at = '2026-12-19T17:00:00.000Z';
    const options = [
      { id: 'build-it', label: 'Build it', detail: 'An option for underscores. Dash stays the default.' },
      { id: 'no', label: 'No' },
    ];
    const reply = { at, by: 'host', answer: { effect: 'reply', text: 'yes, build it', version: 1 } };
    const asks = {
      find: async () => ({ rows: [{ id: 'A2', raiser: 'w1', at }], next: null }),
      child: async () => ({ rows: [], next: null }),
      readAgenda: async () => ({
        etag: 'A2.v2',
        topic: 'A1',
        agenda: { context: '', rounds: [{ action: { type: 'choice', options }, reply }], links: { tasks: [] } },
      }),
    };
    const task = { ...workTask({ stage: 'spec' }, { owner: 'w1' }), createdAt: '2026-01-01T00:00:00.000Z' } as Task;
    const [press] = await new OwnerAnswers(asks as never).presses('w1', task);
    expect(press).toMatchObject({
      words: 'yes, build it',
      option: 'An option for underscores. Dash stays the default.',
    });
  });
});
