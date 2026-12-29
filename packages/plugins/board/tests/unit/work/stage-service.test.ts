import { describe, it } from 'bun:test';
import should from 'should';
import {
  type Task,
  type TaskId,
  type TriageRecord,
  type WorkBlock,
  type WorkStageRequest,
  workSpecOf,
} from '../../../contract/index.ts';
import {
  type BoardCaller,
  BoardError,
  BoardIndex,
  BoardUnavailableError,
  blockedBy,
  bornTitle,
  danglingBy,
} from '../../../daemon/lib/board/index.ts';
import { boardTask, DIRECTORY, MACHINE, NOW } from '../../support/board.ts';
import { APPROVED_SPEC, approveSpec, TOPIC, workTask, workWorld } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const HELPER: BoardCaller = { kind: 'ferret', ferret: 'child' };
const STRANGER: BoardCaller = { kind: 'ferret', ferret: 'stranger' };

const F1 = 'F1' as TaskId;
const F2 = 'F2' as TaskId;
const F3 = 'F3' as TaskId;
const F4 = 'F4' as TaskId;
const F8 = 'F8' as TaskId;

const vague: TriageRecord = triage({
  clarity: clarity({ doneCheckable: false, noBlockingUnknowns: false }, true),
  assumptions: [{ text: 'the goal is not stated', blocking: true }],
  discovery: ['scoping'],
});
const partly: TriageRecord = triage({
  clarity: clarity({ approachKnown: false, noBlockingUnknowns: false }),
  assumptions: [{ text: 'the queue is the cause', blocking: true }],
  discovery: ['investigation'],
});

/** A task triaged vague before a triage refused that: its scoping child F2 is stored, and it waits for it. */
const scopedBefore = (record: TriageRecord = vague): Task[] => [
  {
    ...workTask(
      { kind: 'make', stage: 'triage', triage: record, made: [F2] },
      { id: F1, title: 'Make it nicer', dependsOn: [{ task: { id: F2 }, until: 'done-after', since: NOW }] },
    ),
  },
  workTask({ kind: 'find-out', stage: 'triage', origin: { kind: 'scoping', of: F1 } }, { id: F2, parent: { id: F1 } }),
];

const refusal = async (work: Promise<unknown>): Promise<BoardError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

const stored = (world: ReturnType<typeof workWorld>, id: TaskId): Task => {
  const task = world.store.cards.get(id);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};

describe('WorkService.triage', () => {
  it('should give a legacy task its work block, a triaged event and its lane, and stand it at its spec', async () => {
    // Arrange
    const world = workWorld([boardTask()]);

    // Act
    const answer = await world.work.triage(F1, { triage: triage() }, OWNER);

    // Assert
    const task = stored(world, F1);
    should(task.work).containEql({ kind: 'make', stage: 'spec' });
    should(task.laneId).equal('spec');
    should(task.history.at(-1)).containEql({ type: 'staged', from: 'triage', to: 'spec', lane: 'spec' });
    should(task.history.at(-2)).containEql({
      type: 'triaged',
      kind: 'make',
      size: 'small',
      route: 'spec',
    });
    should(answer.route).equal('spec');
    should(answer.made).deepEqual([]);
    should(answer.card.work?.stage).equal('spec');
    should(answer.card.lane).equal('spec');
    should(world.ports.changes.events.length).be.aboveOrEqual(1);
  });

  it('should let the task owner ferret triage, and refuse a helper and a ferret with no standing', async () => {
    // Arrange
    const world = workWorld([boardTask({ assignee: 'child' })], { helpers: DIRECTORY });

    // Act
    const lead = await world.work.triage(F1, { triage: triage() }, LEAD);
    const helper = await refusal(world.work.triage(F1, { triage: triage() }, HELPER));
    const stranger = await refusal(world.work.triage(F1, { triage: triage() }, STRANGER));

    // Assert
    should(lead.card.work?.kind).equal('make');
    should(helper.code).equal('forbidden');
    should(helper.message).containEql('You are a helper');
    should(stranger.code).equal('forbidden');
  });

  it('should name a task whose title is still cut from the wish, record it, and leave the wish as it was said', async () => {
    const wishes = [
      [
        'I would like to type pebble count into the search box and find that note.',
        'I Would Like to Type',
        'Search finds counts',
      ],
      ['On the notes page it says "0 notes" while three are shown.', 'On the Notes Page It', 'Wrong note count'],
    ] as const;
    for (const [text, title, name] of wishes) {
      should(bornTitle(text)).equal(title);
      const world = workWorld([boardTask({ title, ask: { text, source: 'owner' } })]);

      const answer = await world.work.triage(F1, { triage: triage(), title: name }, LEAD);

      const task = stored(world, F1);
      should(answer.card.title).equal(name);
      should(task.title).equal(name);
      should(task.ask.text).equal(text);
      should(task.history.slice(-2)).containDeepOrdered([{ type: 'triaged' }, { type: 'staged', to: 'spec' }]);
      should(task.history.at(-3)).containEql({ type: 'field-edited', field: 'title' });
    }
  });

  it('should keep a title somebody set, also one an earlier triage gave, and still write the triage', async () => {
    const text = 'I would like to type pebble count into the search box.';
    const ask = { text, source: 'owner' };
    const given = workWorld([boardTask({ title: 'Pebble search', ask })]);
    const twice = workWorld([boardTask({ title: 'I Would Like to Type', ask })]);

    const kept = await given.work.triage(F1, { triage: triage(), title: 'Something else' }, LEAD);
    await twice.work.triage(F1, { triage: triage(), title: 'Search finds counts' }, LEAD);
    const again = await twice.work.triage(F1, { triage: triage({ size: 'medium' }), title: 'Another name' }, LEAD);

    should(kept.card.title).equal('Pebble search');
    should(stored(given, F1).history.map(event => event.type)).not.containEql('field-edited');
    should(stored(given, F1).work.triage?.size).equal('small');
    should(again.card.title).equal('Search finds counts');
    should(stored(twice, F1).work.triage?.size).equal('medium');
  });

  it('should leave the title alone when none is given, and name a task that is still "New work"', async () => {
    const plain = workWorld([
      boardTask({
        title: 'On the Notes Page It',
        ask: { text: 'On the notes page it says "0 notes".', source: 'owner' },
      }),
    ]);
    const unnamed = workWorld([boardTask({ title: 'New work' })]);

    await plain.work.triage(F1, { triage: triage() }, LEAD);
    await unnamed.work.triage(F1, { triage: triage(), title: 'Wrong note count' }, LEAD);

    should(stored(plain, F1).title).equal('On the Notes Page It');
    should(stored(plain, F1).history.map(event => event.type)).not.containEql('field-edited');
    should(stored(unnamed, F1).title).equal('Wrong note count');
  });

  it('should give the task a route makes the new name too', async () => {
    const text = 'I would like to sign in, and nobody can.';
    const world = workWorld([boardTask({ title: bornTitle(text), ask: { text, source: 'owner' } })]);

    await world.work.triage(F1, { triage: triage({ emergency: true }), title: 'Login is down' }, LEAD);

    should(stored(world, F2).title).equal('Mitigate: Login is down');
  });

  it('should refuse a task that does not exist', async () => {
    // Arrange
    const world = workWorld();

    // Act
    const error = await refusal(world.work.triage(F1, { triage: triage() }, OWNER));

    // Assert
    should(error.code).equal('not-found');
  });

  it('should make a mitigation child for an emergency and make the parent wait on it (D7)', async () => {
    // Arrange
    const world = workWorld([boardTask({ title: 'Login is down' })]);

    // Act
    const answer = await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);

    // Assert
    const child = stored(world, F2);
    should(answer.route).equal('mitigate-first');
    should(answer.made).deepEqual([{ id: 'F2' }]);
    should(child.title).equal('Mitigate: Login is down');
    should(child.kind).equal('feature');
    should(child.work).deepEqual({
      kind: 'act',
      stage: 'triage',
      emergency: true,
      priority: 'urgent',
      origin: { kind: 'mitigation', of: 'F1' },
    });
    should(child.parent).deepEqual({ id: 'F1' });
    should(child.owner).equal('lead');
    should(child.visibility).equal('private');
    should(child.laneId).equal('new');
    const parent = stored(world, F1);
    should(parent.work?.emergency).equal(true);
    should(parent.dependsOn).deepEqual([{ task: { id: 'F2' }, until: 'done-after', since: NOW }]);
    should(parent.history.map(event => event.type)).deepEqual(['created', 'triaged', 'depended']);
  });

  it.each([
    ['vague', vague],
    ['partly clear with a blocking unknown', partly],
  ])(
    'should refuse a make task that is %s with the command that makes it a Discovery, and write nothing',
    async (_what, record) => {
      // Arrange
      const world = workWorld([boardTask({ title: 'Make it nicer' })]);

      // Act
      const error = await refusal(world.work.triage(F1, { triage: record }, LEAD));
      const answer = await world.work.triage(F1, { triage: { ...record, kind: 'find-out' } }, LEAD);

      // Assert: the task itself becomes the Discovery, with no child
      should(error.message).containEql('fy task triage F1 --kind discovery');
      should(answer.made).deepEqual([]);
      should([...world.store.cards.keys()]).deepEqual(['F1']);
      should(stored(world, F1).work).containEql({ kind: 'find-out', stage: 'work' });
    },
  );

  it('should make no child for a clear task', async () => {
    // Arrange
    const world = workWorld([boardTask()]);

    // Act
    const clear = await world.work.triage(F1, { triage: triage() }, OWNER);

    // Assert
    should(clear.route).equal('spec');
    should([...world.store.cards.keys()]).deepEqual(['F1']);
  });

  it('should refuse a record the rules refuse BEFORE it makes anything for the route', async () => {
    // Arrange: a task already at spec cannot be triaged, and its emergency record would have made a child
    const plan = workSpecOf({ version: 1, markdown: '## Goal\n\nA plan somebody wrote.' });
    const world = workWorld([workTask({ stage: 'spec', triage: triage(), spec: plan }, { id: 'F1' })]);

    // Act
    const error = await refusal(world.work.triage(F1, { triage: triage({ emergency: true }) }, OWNER));

    // Assert
    should(error.code).equal('invalid');
    should([...world.store.cards.keys()]).deepEqual(['F1']);
  });

  it('should refuse a second triage once it made work under the task, and keep the first record', async () => {
    // Arrange
    const world = workWorld([boardTask()]);
    await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);

    // Act
    const error = await refusal(world.work.triage(F1, { triage: triage() }, LEAD));

    // Assert
    should(error.message).containEql('work was made under it');
    should(stored(world, F1).work?.emergency).equal(true);
  });

  it('should answer a retried request once: one triage event, one child', async () => {
    // Arrange
    const world = workWorld([boardTask()]);
    const request = { triage: triage({ emergency: true }) };

    // Act
    await world.work.triage(F1, request, LEAD, 'req-1');
    const again = await world.work.triage(F1, request, LEAD, 'req-1');

    // Assert
    should([...world.store.cards.keys()].toSorted()).deepEqual(['F1', 'F2']);
    should(stored(world, F1).history.filter(event => event.type === 'triaged').length).equal(1);
    should(again.made).deepEqual([{ id: 'F2' }]);
  });

  it('should leave no child behind when the parent write fails, and make exactly one when the call is made again', async () => {
    // Arrange: the first attempt cannot store the parent
    const world = workWorld([boardTask()]);
    const real = world.store.write.bind(world.store);
    let failing = true;
    world.store.write = async (id, decide, stamp, options) => {
      if (failing && id === F1) {
        failing = false;
        throw new Error('the disk went away');
      }
      return await real(id, decide, stamp, options);
    };

    // Act
    const first = await refusalOrError(world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD));
    const afterFirst = [...world.store.cards.keys()];
    const second = await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);

    // Assert
    should(first.message).equal('the disk went away');
    should(afterFirst).deepEqual(['F1']);
    should([...world.store.cards.keys()].toSorted()).deepEqual(['F1', 'F2']);
    should(second.made).deepEqual([{ id: 'F2' }]);
    should(stored(world, F1).dependsOn.map(each => each.task.id)).deepEqual(['F2']);
  });
});

const refusalOrError = async (work: Promise<unknown>): Promise<Error> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error('expected a failure');
};

describe('WorkService.move', () => {
  /** A task triaged by `record` and standing at `stage`. */
  const at = (stage: WorkStageRequest['stage'], record: TriageRecord = triage()): Task =>
    boardTask({
      work: {
        kind: record.kind,
        stage,
        triage: record,
        discovery: {
          outcome: null,
          assumptions: record.assumptions.map(each => ({ ...each, status: 'open' as const })),
        },
        ...(stage === 'spec' ? { spec: APPROVED_SPEC } : {}),
      },
    });

  it('should move the task, write a staged event with the lane it landed in, and tell the feed', async () => {
    // Arrange
    const world = workWorld([at('triage')]);

    // Act
    const answer = await world.work.move(F1, { stage: 'spec', reason: 'it is clear' }, OWNER);

    // Assert
    const task = stored(world, F1);
    should(task.work?.stage).equal('spec');
    should(task.laneId).equal('spec');
    should(task.history.at(-1)).containEql({
      type: 'staged',
      from: 'triage',
      to: 'spec',
      reason: 'it is clear',
      lane: 'spec',
    });
    should(answer.card.lane).equal('spec');
    should(world.ports.changes.events.length).be.aboveOrEqual(1);
  });

  it('should move through the whole make path, writing the milestones', async () => {
    // Arrange
    const world = workWorld([at('triage')]);

    // Act
    for (const stage of ['spec', 'work', 'built', 'done'] as const) {
      if (stage === 'work') approveSpec(world, F1);
      await world.work.move(F1, { stage }, OWNER);
    }

    // Assert
    const task = stored(world, F1);
    should(task.work?.stage).equal('done');
    should(task.work?.milestones).deepEqual({ builtAt: NOW });
    should(task.laneId).equal('done');
  });

  it('should refuse a move the contract refuses, with its code, and write nothing', async () => {
    // Arrange
    const world = workWorld([at('triage', partly)]);
    const before = stored(world, F1);

    // Act
    const error = await refusal(world.work.move(F1, { stage: 'spec' }, OWNER));

    // Assert
    should(error.code).equal('invalid');
    should(error.message).containEql('discovery-required');
    should(stored(world, F1)).equal(before);
  });

  it('should refuse failed: only the scheduler writes it', async () => {
    // Arrange
    const world = workWorld([at('work')]);

    // Act
    const error = await refusal(world.work.move(F1, { stage: 'failed' }, OWNER));

    // Assert
    should(error.message).containEql('only by the scheduler');
    should(stored(world, F1).work?.stage).equal('work');
  });

  it('should say what else holds a task back from built, and nothing when only the review is missing', async () => {
    // Arrange
    const free = at('work');
    const waiting = { ...at('work'), dependsOn: [{ task: { id: 'F2' }, until: 'shipped' as const }] };
    const world = workWorld([waiting, boardTask({ id: 'F2' })]);

    // Act
    const nothing = await world.work.otherwiseRefused(free);
    const other = await world.work.otherwiseRefused(waiting);

    // Assert
    should(nothing).be.undefined();
    should(other?.code).equal('blocked-by');
    should(other?.message).containEql('&F2');
    should(stored(world, F1).work?.stage).equal('work');
  });

  it('should refuse the start of the work while what the task waits on is not done, and allow parking', async () => {
    // Arrange
    const waiting = { ...at('spec'), dependsOn: [{ task: { id: 'F2' }, until: 'shipped' as const }] };
    const world = workWorld([waiting, boardTask({ id: 'F2' })]);

    // Act
    const error = await refusal(world.work.move(F1, { stage: 'work' }, OWNER));
    const parked = await world.work.move(F1, { stage: 'parked' }, OWNER);

    // Assert
    should(error.code).equal('blocked-by');
    should(error.message).containEql('&F2');
    should(parked.card.work?.stage).equal('parked');
  });

  it('should ask the topic’s word once when its first task reaches work by the move path, whatever its spec needed', async () => {
    // Arrange: two tasks of one topic with no word yet, both past spec with a yes already given (nothing at spec raised the question)
    const topic = { ...at('spec'), work: { ...(at('spec').work as WorkBlock), topic: TOPIC } };
    const world = workWorld(
      [
        { ...topic, id: F1 },
        { ...topic, id: F2 },
      ],
      {
        topics: { A7: { autonomy: undefined, pinned: [] } },
      },
    );

    // Act
    await world.work.move(F1, { stage: 'work' }, OWNER);
    await world.work.move(F2, { stage: 'work' }, OWNER);

    // Assert: starting work raises no topic question (it follows the owner's yes to a second plan), and no approval was asked
    should(world.raised.autonomy).have.length(0);
    should(world.raised.approvals).have.length(0);
  });

  it('should not ask the topic’s word when the topic already has one, or on a move that does not start work', async () => {
    const topic = { ...at('spec'), work: { ...(at('spec').work as WorkBlock), topic: TOPIC } };
    const answered = workWorld([{ ...topic, id: F1 }], { topics: { A7: { autonomy: 'own', pinned: [] } } });
    const parked = workWorld([{ ...topic, id: F1 }], { topics: { A7: { autonomy: undefined, pinned: [] } } });

    await answered.work.move(F1, { stage: 'work' }, OWNER);
    await parked.work.move(F1, { stage: 'plans' }, OWNER).catch(() => undefined);

    should(answered.raised.autonomy).have.length(0);
    should(parked.raised.autonomy).have.length(0);
  });

  it('should let the work start once what it waited on is done', async () => {
    // Arrange: F2 is a Work task of kind act, done
    const waiting = { ...at('spec'), dependsOn: [{ task: { id: 'F2' }, until: 'shipped' as const }] };
    const finished = workTask({ kind: 'act', stage: 'done' }, { id: 'F2' });
    const world = workWorld([waiting, finished]);

    // Act
    const answer = await world.work.move(F1, { stage: 'work' }, OWNER);

    // Assert
    should(answer.card.work?.stage).equal('work');
  });

  it('should record a discovery outcome without moving, and then move on', async () => {
    // Arrange
    const world = workWorld([at('discovery', partly)]);

    // Act
    const record = await world.work.move(
      F1,
      { stage: 'discovery', discovery: { outcome: { outcome: 'clear' }, settle: ['the queue is the cause'], add: [] } },
      OWNER,
    );
    const moved = await world.work.move(F1, { stage: 'spec' }, OWNER);

    // Assert
    should(record.card.work?.discovery?.outcome).deepEqual({ outcome: 'clear' });
    should(moved.card.work?.stage).equal('spec');
    const events = stored(world, F1).history.filter(event => event.type === 'staged');
    should(events.map(event => (event.type === 'staged' ? [event.from, event.to] : []))).deepEqual([
      ['discovery', 'discovery'],
      ['discovery', 'spec'],
    ]);
  });

  const own = (id: string, overrides: Partial<Task> = {}): Task =>
    boardTask({ id: id as TaskId, parent: { id: F1 }, ...overrides });
  const fan = (children: string[]): WorkStageRequest => ({
    stage: 'discovery',
    discovery: { outcome: { outcome: 'fanned-out', children }, settle: [], add: [] },
  });

  it('should refuse a fan-out into a task that is not there, into itself, or into one that is not its own', async () => {
    // Arrange
    const world = workWorld([at('discovery', partly), own('F3'), boardTask({ id: 'F4' })]);

    // Act
    const missing = await refusal(world.work.move(F1, fan(['F9']), OWNER));
    const itself = await refusal(world.work.move(F1, fan(['F1']), OWNER));
    const stranger = await refusal(world.work.move(F1, fan(['F3', 'F4']), OWNER));
    const fine = await world.work.move(F1, fan(['F3']), OWNER);

    // Assert
    should(missing.message).containEql('&F9');
    should(itself.message).containEql('itself');
    should(stranger.message).containEql('&F4 is not under &F1');
    should(fine.card.work?.stage).equal('discovery');
    should(fine.card.work?.discovery?.outcome).deepEqual({ outcome: 'fanned-out', children: ['F3'] });
  });

  it('should hold a fanned-out discovery on each child in the same write: clear and inconclusive wait until the children are done (D8)', async () => {
    // Arrange
    const world = workWorld([at('discovery', partly), own('F3'), own('F4')]);
    const clear: WorkStageRequest = {
      stage: 'discovery',
      discovery: { outcome: { outcome: 'clear' }, settle: ['the queue is the cause'], add: [] },
    };
    const inconclusive: WorkStageRequest = {
      stage: 'discovery',
      discovery: { outcome: { outcome: 'inconclusive', learned: 'not yet', options: ['park'] }, settle: [], add: [] },
    };

    // Act
    await world.work.move(F1, fan(['F3', 'F4']), OWNER);
    const waits = stored(world, F1).dependsOn;
    const heldClear = await refusal(world.work.move(F1, clear, OWNER));
    const heldInconclusive = await refusal(world.work.move(F1, inconclusive, OWNER));
    const heldMove = await refusal(world.work.move(F1, { stage: 'spec' }, OWNER));
    world.store.cards.set(F3, workTask({ kind: 'act', stage: 'done' }, { id: F3, parent: { id: F1 } }));
    const half = await refusal(world.work.move(F1, clear, OWNER));
    world.store.cards.set(F4, workTask({ kind: 'act', stage: 'done' }, { id: F4, parent: { id: F1 } }));
    await world.work.move(F1, clear, OWNER);
    const moved = await world.work.move(F1, { stage: 'spec' }, OWNER);

    // Assert
    should(waits).deepEqual([
      { task: { id: 'F3' }, until: 'done-after', since: NOW },
      { task: { id: 'F4' }, until: 'done-after', since: NOW },
    ]);
    should(stored(world, F1).history.filter(event => event.type === 'depended').length).equal(2);
    should(heldClear.code).equal('blocked-by');
    should(heldClear.message).containEql('&F3, &F4');
    should(heldInconclusive.code).equal('blocked-by');
    should(heldMove.code).equal('invalid');
    should(half.message).containEql('&F4');
    should(moved.card.work?.stage).equal('spec');
  });

  it('should add no second wait for a child it already waits on, and refuse a dropped child and a loop', async () => {
    // Arrange
    const gone = own('F5', { dropped: { reason: 'not needed', at: NOW } });
    const loop = own('F6', { dependsOn: [{ task: { id: 'F1' }, until: 'shipped' as const }] });
    const world = workWorld([at('discovery', partly), own('F3'), gone, loop]);

    // Act
    await world.work.move(F1, fan(['F3']), OWNER);
    await world.work.move(F1, fan(['F3']), OWNER);
    const dropped = await refusal(world.work.move(F1, fan(['F5']), OWNER));
    const looped = await refusal(world.work.move(F1, fan(['F6']), OWNER));

    // Assert
    should(stored(world, F1).dependsOn.length).equal(1);
    should(dropped.message).containEql('&F5 is dropped');
    should(looped.message).containEql('close a loop');
  });

  describe('a wait the task already holds on a named child (round 5)', () => {
    const until = (task: Task, id: string, wait: Partial<Task['dependsOn'][number]>): Task => ({
      ...task,
      dependsOn: [{ task: { id }, since: NOW, ...wait } as Task['dependsOn'][number]],
    });
    const overridden = { by: 'owner', reason: 'go ahead', at: NOW } as const;

    it('should refuse a fan-out behind an owner-overridden spec-after wait and record nothing (GPT 4)', async () => {
      // Arrange: F1 in discovery with an overridden spec-after on its live child F2
      const held = until(at('discovery', partly), 'F2', { until: 'spec-after', override: overridden });
      const world = workWorld([held, own('F2')]);

      // Act
      const error = await refusal(world.work.move(F1, fan(['F2']), OWNER));

      // Assert: the refusal names the existing wait; the task is exactly as it was (no outcome, no event, the one old edge)
      should(error.code).equal('invalid');
      should(error.message).containEql(
        '&F1 already waits on &F2 (spec-after, overridden by the owner): unblock it first',
      );
      should(stored(world, F1)).equal(held);
      const view = await world.board.view(F1);
      should(view.card.blockedBy).deepEqual([]);
      should(stored(world, F1).work?.discovery?.outcome).equal(null);
    });

    it('should refuse a fan-out behind any other wait on the child: another kind, an override, or another freeing event', async () => {
      // Arrange
      const cases: readonly Partial<Task['dependsOn'][number]>[] = [
        { until: 'spec-after' },
        { until: 'build-after' },
        { until: 'done-after', override: overridden },
        { until: 'done-after', freedBy: 'built' },
      ];

      for (const wait of cases) {
        const held = until(at('discovery', partly), 'F2', wait);
        const world = workWorld([held, own('F2')]);

        // Act
        const error = await refusal(world.work.move(F1, fan(['F2']), OWNER));

        // Assert
        should(error.message).containEql('&F1 already waits on &F2');
        should(stored(world, F1)).equal(held);
      }
    });

    it('should refuse the whole fan-out when one of two children is behind a clashing wait, and write nothing', async () => {
      // Arrange
      const held = until(at('discovery', partly), 'F2', { until: 'spec-after' });
      const world = workWorld([held, own('F2'), own('F3')]);

      // Act
      const error = await refusal(world.work.move(F1, fan(['F3', 'F2']), OWNER));

      // Assert
      should(error.message).containEql('&F2');
      should(error.message).not.containEql('&F3 (');
      should(stored(world, F1)).equal(held);
    });

    it('should still reuse an equivalent done-after wait: no second edge and no second depended event', async () => {
      // Arrange
      const same = until(at('discovery', partly), 'F2', { until: 'done-after' });
      const world = workWorld([same, own('F2')]);

      // Act
      await world.work.move(F1, fan(['F2']), OWNER);

      // Assert: the move wrote its staged event only; the one edge stays
      should(stored(world, F1).dependsOn.length).equal(1);
      should(stored(world, F1).history.filter(event => event.type === 'depended').length).equal(0);
    });

    it('should write a new wait in the place of a freed history entry', async () => {
      // Arrange
      const freed = until(at('discovery', partly), 'F2', { until: 'shipped', freedAt: NOW });
      const world = workWorld([freed, own('F2'), own('F3')]);

      // Act
      await world.work.move(F1, fan(['F2', 'F3']), OWNER);

      // Assert
      should(stored(world, F1).dependsOn.map(wait => [wait.task.id, wait.until, wait.freedAt])).deepEqual([
        ['F2', 'done-after', undefined],
        ['F3', 'done-after', undefined],
      ]);
    });
  });

  it('should refuse a fan-out that would pass the dependency limit, and write nothing', async () => {
    // Arrange
    const crowded = at('discovery', partly);
    const full = {
      ...crowded,
      dependsOn: Array.from({ length: 128 }, (_, at) => ({ task: { id: `F${at + 100}` }, until: 'shipped' as const })),
    };
    const world = workWorld([full, own('F3')]);

    // Act
    const error = await refusal(world.work.move(F1, fan(['F3']), OWNER));

    // Assert
    should(error.code).equal('invalid');
    should(stored(world, F1)).equal(full);
  });

  it('should let the ferret holding a task move it, and refuse one that only reads it', async () => {
    // Arrange
    const held = { ...at('triage'), assignee: 'child' };
    const world = workWorld([held], { helpers: DIRECTORY });

    // Act
    const helper = await world.work.move(F1, { stage: 'spec' }, HELPER);
    const stranger = await refusal(world.work.move(F1, { stage: 'work' }, STRANGER));

    // Assert
    should(helper.card.work?.stage).equal('spec');
    should(stranger.code).equal('forbidden');
  });

  it('should answer a retried request once: one staged event', async () => {
    // Arrange
    const world = workWorld([at('triage')]);

    // Act
    await world.work.move(F1, { stage: 'spec' }, OWNER, 'req-9');
    await world.work.move(F1, { stage: 'spec' }, OWNER, 'req-9');

    // Assert
    should(stored(world, F1).history.filter(event => event.type === 'staged').length).equal(1);
  });

  it('should keep the stage where it was when card.moving says no to the lane change', async () => {
    // Arrange
    const world = workWorld([{ ...boardTask(), work: { kind: 'make', stage: 'triage', triage: triage() } }], {
      moving: async () => ({ allow: false, reason: 'not now' }),
    });
    const before = stored(world, F1);

    // Act
    const error = await refusal(world.work.move(F1, { stage: 'spec' }, OWNER));

    // Assert
    should(error.code).equal('forbidden');
    should(error.message).equal('not now');
    should(stored(world, F1)).equal(before);
  });

  it('should ask card.moving once per lane change and not when the stage moves inside its lane', async () => {
    // Arrange
    const asked: string[] = [];
    const world = workWorld([{ ...at('spec'), laneId: 'spec' }], {
      moving: async input => {
        asked.push(`${input.from}>${input.to}`);
        return { allow: true };
      },
    });

    // Act: spec -> plans stays in the Spec lane (the spec splits only with a spec; the move is refused), so use triage -> spec first
    await world.work.move(F1, { stage: 'work' }, OWNER);

    // Assert
    should(asked).deepEqual(['spec>ready']);
  });
});

describe('WorkService.triage: the record, the child and the wait are ONE write', () => {
  it('should keep the task as it was when card.moving vetoes the lane move', async () => {
    // Arrange
    const world = workWorld([{ ...boardTask(), work: { kind: 'make', stage: 'triage', triage: triage() } }], {
      moving: async () => ({ allow: false, reason: 'not now' }),
    });
    const before = stored(world, F1);

    // Act
    const error = await refusal(world.work.move(F1, { stage: 'spec', reason: 'clear' }, OWNER));

    // Assert
    should(error.message).equal('not now');
    should([...world.store.cards.keys()]).deepEqual(['F1']);
    should(stored(world, F1)).equal(before);
  });

  it('should leave no child when the parent already waits on 128 tasks (the dependency limit)', async () => {
    // Arrange
    const crowded = {
      ...boardTask(),
      dependsOn: Array.from({ length: 128 }, (_, at) => ({ task: { id: `F${at + 100}` }, until: 'shipped' as const })),
    };
    const world = workWorld([crowded]);

    // Act
    const emergency = await refusal(world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD));

    // Assert
    should(emergency.code).equal('invalid');
    should([...world.store.cards.keys()]).deepEqual(['F1']);
    should(stored(world, F1)).equal(crowded);
  });

  it('should let a clear task be triaged again as an emergency while it has no work under it: one child, one record', async () => {
    // Arrange
    const world = workWorld([boardTask()]);
    await world.work.triage(F1, { triage: triage() }, LEAD, 'first');

    // Act
    const second = await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD, 'second');

    // Assert
    should(second.route).equal('mitigate-first');
    should(second.made).deepEqual([{ id: 'F2' }]);
    should(stored(world, F1).dependsOn.map(each => each.task.id)).deepEqual(['F2']);
    should(stored(world, F2).work?.origin).deepEqual({ kind: 'mitigation', of: 'F1' });
  });

  it('should fit the child title to the title schema for a one-word 200-character title, and keep the whole one in the brief', async () => {
    // Arrange
    const long = 'x'.repeat(200);
    const world = workWorld([boardTask({ title: long })]);

    // Act
    const emergency = await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);

    // Assert
    should(emergency.made.length).equal(1);
    for (const made of emergency.made) {
      const child = stored(world, made.id as TaskId);
      should(child.title.length).be.belowOrEqual(200);
      should(child.brief).containEql(long);
    }
  });
});

describe('WorkService: a task made to mitigate an emergency', () => {
  it('should keep its emergency and urgency through its own triage, with or without --emergency, and make no mitigation of its own', async () => {
    // Arrange
    const world = workWorld([boardTask({ title: 'Login is down' })]);
    await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);

    // Act
    const plain = await world.work.triage(F2, { triage: triage({ kind: 'act' }) }, LEAD);
    const again = await world.work.triage(F2, { triage: triage({ kind: 'act', emergency: true }) }, LEAD);

    // Assert
    should([...world.store.cards.keys()].toSorted()).deepEqual(['F1', 'F2']);
    should([plain.route, again.route]).deepEqual(['spec', 'spec']);
    should(stored(world, F2).work).containEql({
      kind: 'act',
      stage: 'spec',
      emergency: true,
      priority: 'urgent',
      origin: { kind: 'mitigation', of: 'F1' },
    });
  });

  it('should keep the parent in triage while its mitigation is open: not to discovery, not to the spec', async () => {
    // Arrange
    const world = workWorld([boardTask({ id: 'F1' }), boardTask({ id: 'F7' })]);
    await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);
    await world.work.triage('F7' as TaskId, { triage: { ...partly, emergency: true } }, LEAD);

    // Act
    const spec = await refusal(world.work.move(F1, { stage: 'spec' }, OWNER));
    const discovery = await refusal(world.work.move('F7' as TaskId, { stage: 'discovery' }, OWNER));
    // the mitigation of F1 is the first task the counter issues after F7: F8
    world.store.cards.set(
      F8,
      workTask(
        { kind: 'act', stage: 'done', origin: { kind: 'mitigation', of: 'F1' } },
        { id: F8, parent: { id: F1 } },
      ),
    );
    const moved = await world.work.move(F1, { stage: 'spec' }, LEAD);

    // Assert
    should(spec.code).equal('blocked-by');
    should(spec.message).containEql('mitigation &F8');
    should(discovery.message).containEql('mitigation');
    should(moved.card.work?.stage).equal('spec');
  });
});

describe('WorkService: the holds are read from the ids stored on the parent (O1)', () => {
  /** What a reparent does to the child: it is no longer under its parent, and nothing else changes. */
  const reparented = (world: ReturnType<typeof workWorld>, id: TaskId) =>
    world.store.cards.set(id, { ...stored(world, id), parent: null });

  it('should store the made ids on the parent block, and nothing when triage made nothing', async () => {
    // Arrange
    const world = workWorld([boardTask({ id: 'F1' }), boardTask({ id: 'F5' })]);

    // Act
    await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);
    await world.work.triage('F5' as TaskId, { triage: triage() }, LEAD);

    // Assert
    should(stored(world, F1).work?.made).deepEqual(['F6']);
    should(stored(world, 'F5' as TaskId).work?.made).equal(undefined);
  });

  it('should keep an emergency in triage after its mitigation is reparented away (probe a)', async () => {
    // Arrange
    const world = workWorld([boardTask({ id: 'F1' }), boardTask({ id: 'F5' })]);
    const clear = await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);
    const open = await world.work.triage('F5' as TaskId, { triage: { ...partly, emergency: true } }, LEAD);
    reparented(world, clear.made[0]?.id as TaskId);
    reparented(world, open.made[0]?.id as TaskId);

    // Act
    const spec = await refusal(world.work.move(F1, { stage: 'spec' }, OWNER));
    const discovery = await refusal(world.work.move('F5' as TaskId, { stage: 'discovery' }, OWNER));

    const said = await world.work.move(F1, { stage: 'spec', reason: 'the harm is stopped' }, LEAD);

    // Assert: the strict table holds; a ferret that says where the task really stands reads what is open
    should(said.next).containEql('its mitigation');
    should(spec.code).equal('blocked-by');
    should(spec.message).containEql('until its mitigation');
    should(discovery.code).equal('blocked-by');
  });

  it('should keep a vague task out of spec and discovery-clear after its scoping is reparented away (probe b)', async () => {
    // Arrange
    const world = workWorld(scopedBefore());
    reparented(world, F2);
    await world.work.move(F1, { stage: 'discovery' }, LEAD);

    // Act
    const cleared = await refusal(
      world.work.move(
        F1,
        {
          stage: 'discovery',
          discovery: { settle: ['the goal is not stated'], add: [], outcome: { outcome: 'clear' } },
        },
        LEAD,
      ),
    );
    // a discovery recorded clear before (the scoping was open then) is still held out of spec
    world.store.cards.set(F1, {
      ...stored(world, F1),
      work: {
        ...(stored(world, F1).work as WorkBlock),
        discovery: {
          outcome: { outcome: 'clear' },
          assumptions: [{ text: 'the goal is not stated', blocking: true, status: 'settled' }],
        },
      },
    });
    const spec = await refusal(world.work.move(F1, { stage: 'spec' }, OWNER));

    // Assert
    should(cleared.code).equal('blocked-by');
    should(cleared.message).containEql('its scoping');
    should(spec.code).equal('blocked-by');
    should(spec.message).containEql('reach spec until its scoping');
  });

  it('should release the hold only when the reparented child is done, and still not triage the parent again while it lives', async () => {
    // Arrange
    const world = workWorld([boardTask()]);
    const made = await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);
    const mitigation = made.made[0]?.id as TaskId;
    reparented(world, mitigation);

    // Act
    const again = await refusal(world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD));
    world.store.cards.set(mitigation, {
      ...stored(world, mitigation),
      work: { ...(stored(world, mitigation).work as WorkBlock), stage: 'done' },
    });
    const moved = await world.work.move(F1, { stage: 'spec' }, LEAD);

    // Assert
    should(again.message).containEql('work was made under it');
    should(moved.card.work?.stage).equal('spec');
  });

  it('should not treat a task as made for another: only a stored id whose origin names the parent holds it', async () => {
    // Arrange: F1 lists F9, but F9 was made for F3
    const world = workWorld([
      workTask({ kind: 'make', stage: 'triage', triage: triage({ emergency: true }), made: ['F9'] }, { id: 'F1' }),
      workTask({ kind: 'act', stage: 'triage', origin: { kind: 'mitigation', of: 'F3' } }, { id: 'F9' }),
    ]);

    // Act
    const moved = await world.work.move(F1, { stage: 'spec' }, LEAD);

    // Assert
    should(moved.card.work?.stage).equal('spec');
  });

  it('should let a stored task holding one assumption text twice move and be triaged again, never frozen (O2)', async () => {
    // Arrange: stored before a text had to be unique
    const twice = [
      { text: 'the queue is the cause', blocking: true },
      { text: 'the queue is the cause', blocking: false },
    ];
    const world = workWorld([
      workTask({
        kind: 'make',
        stage: 'triage',
        triage: { ...partly, assumptions: twice },
        discovery: { outcome: null, assumptions: twice.map(each => ({ ...each, status: 'open' as const })) },
      }),
    ]);

    // Act
    const refused = await refusal(
      world.work.triage(F1, { triage: { ...partly, kind: 'find-out', assumptions: twice } }, LEAD),
    );
    const moved = await world.work.move(F1, { stage: 'discovery' }, LEAD);
    const again = await world.work.triage(F1, { triage: triage() }, LEAD).catch((error: unknown) => error);

    // Assert
    should(refused.message).containEql('is raised twice');
    should(moved.card.work?.stage).equal('discovery');
    should(again instanceof BoardError && again.message).containEql('is at discovery');
  });

  it('should let a stored duplicate-text task at triage be triaged again with the text once', async () => {
    // Arrange
    const twice = [
      { text: 'the queue is the cause', blocking: true },
      { text: 'the queue is the cause', blocking: false },
    ];
    const world = workWorld([workTask({ kind: 'make', stage: 'triage', triage: { ...partly, assumptions: twice } })]);

    // Act
    const answer = await world.work.triage(F1, { triage: { ...partly, kind: 'find-out' } }, LEAD);

    // Assert
    should(answer.route).equal('discovery');
    should(stored(world, F1).work?.discovery?.assumptions.length).equal(1);
  });
});

describe('WorkService: a replayed request answers the first one', () => {
  it('should answer a triage replay with ITS OWN route and children, not the newest triage’s', async () => {
    // Arrange
    const world = workWorld([boardTask()]);
    const first = await world.work.triage(F1, { triage: triage() }, LEAD, 'clear');
    await world.work.triage(F1, { triage: triage({ size: 'large' }) }, LEAD, 'large');

    // Act
    const again = await world.work.triage(F1, { triage: triage() }, LEAD, 'clear');

    // Assert
    should(first.route).equal('spec');
    should(again.route).equal('spec');
    should(again.made).deepEqual([]);
    should(stored(world, F1).history.filter(event => event.type === 'triaged').length).equal(2);
  });

  it('should answer a stage replay with no route, even after a triage answered another route', async () => {
    // Arrange
    const world = workWorld([boardTask()]);
    await world.work.triage(F1, { triage: triage() }, LEAD);
    const first = await world.work.move(F1, { stage: 'spec' }, LEAD, 'to-spec');

    // Act
    const again = await world.work.move(F1, { stage: 'spec' }, LEAD, 'to-spec');

    // Assert
    should(first.route).equal(undefined);
    should(again.route).equal(undefined);
    should(again.made).deepEqual([]);
    should(stored(world, F1).history.filter(event => event.type === 'staged').length).equal(1);
  });

  it('should answer a stage replay before checks that can change after the commit: a dependency added later', async () => {
    // Arrange
    const world = workWorld([
      { ...boardTask(), work: { kind: 'make', stage: 'spec', triage: triage(), spec: APPROVED_SPEC } },
    ]);
    await world.work.move(F1, { stage: 'work' }, OWNER, 'start');
    const started = stored(world, F1);
    world.store.cards.set(F1, { ...started, dependsOn: [{ task: { id: 'F9' }, until: 'shipped' }] });
    world.store.cards.set('F9' as TaskId, boardTask({ id: 'F9' }));

    // Act
    const again = await world.work.move(F1, { stage: 'work' }, OWNER, 'start');

    // Assert
    should(again.card.work?.stage).equal('work');
  });

  it('should refuse the same request id with another body', async () => {
    // Arrange
    const world = workWorld([boardTask()]);
    await world.work.triage(F1, { triage: triage() }, LEAD, 'k');

    // Act / Assert
    await should(world.work.triage(F1, { triage: partly }, LEAD, 'k')).rejected();
  });
});

describe('WorkService.move: the dependency rule is read inside the write', () => {
  it('should refuse the work when a dependency was added after the caller looked and before the write', async () => {
    // Arrange
    const world = workWorld([
      { ...boardTask(), work: { kind: 'make', stage: 'spec', triage: triage() } },
      boardTask({ id: 'F2' }),
    ]);
    const real = world.store.write.bind(world.store);
    world.store.write = async (id, decide, stamp, options) => {
      const held = world.store.cards.get(id);
      if (held !== undefined)
        world.store.cards.set(id, { ...held, dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] });
      return await real(id, decide, stamp, options);
    };

    // Act
    const error = await refusal(world.work.move(F1, { stage: 'work' }, OWNER));

    // Assert
    should(error.code).equal('blocked-by');
    should(stored(world, F1).work?.stage).equal('spec');
  });
});

describe('WorkService.move: tracked assumptions', () => {
  it('should start tracking triage’s assumptions when none are stored, so a clear with nothing settled is refused', async () => {
    // Arrange
    const task = boardTask({ work: { kind: 'make', stage: 'discovery', triage: partly } });
    const world = workWorld([task]);

    // Act
    const error = await refusal(
      world.work.move(
        F1,
        { stage: 'discovery', discovery: { outcome: { outcome: 'clear' }, settle: [], add: [] } },
        OWNER,
      ),
    );

    // Assert
    should(error.message).containEql('no blocking assumption left open');
    should(stored(world, F1)).equal(task);
  });

  it('should refuse a move on a tracked list that is missing an assumption triage raised', async () => {
    // Arrange
    const world = workWorld([
      boardTask({
        work: { kind: 'make', stage: 'discovery', triage: partly, discovery: { outcome: null, assumptions: [] } },
      }),
    ]);

    // Act
    const error = await refusal(world.work.move(F1, { stage: 'parked' }, OWNER));

    // Assert
    should(error.message).containEql('tracks too few assumptions');
  });
});

describe('WorkService: a task that changes under a write, and a request that races its own replay', () => {
  it('should refuse a triage whose route changed between the first look and the write, and make nothing', async () => {
    // Arrange: between the look and the write the task became a mitigation, whose triage makes no mitigation of its own
    const world = workWorld([boardTask()]);
    const real = world.store.write.bind(world.store);
    world.store.write = async (id, decide, stamp, options) => {
      const held = world.store.cards.get(id) as Task;
      world.store.cards.set(id, {
        ...held,
        work: { kind: 'act', stage: 'triage', origin: { kind: 'mitigation', of: 'F9' } },
      });
      return await real(id, decide, stamp, options);
    };

    // Act
    const error = await refusal(world.work.triage(F1, { triage: triage({ kind: 'act', emergency: true }) }, LEAD));

    // Assert
    should(error.code).equal('version-conflict');
    should([...world.store.cards.keys()]).deepEqual(['F1']);
  });

  it('should answer a triage that lost the race to its own replay with the first write’s route and children', async () => {
    // Arrange: the same request is written twice inside the store: the second is the replay
    const world = workWorld([boardTask()]);
    const real = world.store.write.bind(world.store);
    world.store.write = async (id, decide, stamp, options) => {
      await real(id, decide, stamp, options);
      return await real(id, decide, stamp, options);
    };

    // Act
    const answer = await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD, 'race');

    // Assert
    should(answer.route).equal('mitigate-first');
    should(answer.made).deepEqual([{ id: 'F2' }]);
    should([...world.store.cards.keys()].toSorted()).deepEqual(['F1', 'F2']);
  });

  it('should answer a stage move that lost the race to its own replay with the task and no route', async () => {
    // Arrange
    const world = workWorld([{ ...boardTask(), work: { kind: 'make', stage: 'triage', triage: triage() } }]);
    const real = world.store.write.bind(world.store);
    world.store.write = async (id, decide, stamp, options) => {
      await real(id, decide, stamp, options);
      return await real(id, decide, stamp, options);
    };

    // Act
    const answer = await world.work.move(F1, { stage: 'spec' }, OWNER, 'race');

    // Assert
    should(answer.route).equal(undefined);
    should(answer.card.work?.stage).equal('spec');
  });
});

describe('WorkService: a hold is a recorded fact, never a dependency edge', () => {
  const discovering = (): Task =>
    boardTask({
      work: {
        kind: 'make',
        stage: 'discovery',
        triage: partly,
        discovery: { outcome: null, assumptions: [{ text: 'the queue is the cause', blocking: true, status: 'open' }] },
      },
    });
  const fanOut = (children: string[]): WorkStageRequest => ({
    stage: 'discovery',
    discovery: { outcome: { outcome: 'fanned-out', children }, settle: [], add: [] },
  });
  const clear: WorkStageRequest = {
    stage: 'discovery',
    discovery: { outcome: { outcome: 'clear' }, settle: ['the queue is the cause'], add: [] },
  };
  const child = (id: string, work: Parameters<typeof workTask>[0], overrides: Partial<Task> = {}): Task =>
    workTask(work, { id: id as TaskId, parent: { id: F1 }, ...overrides });

  it('should keep a fanned-out discovery open while a make child is only BUILT, and when the edge to it is deleted (G2)', async () => {
    // Arrange: F2 is built, not done; the fan-out waits on it through the stored children and an edge
    const world = workWorld([
      discovering(),
      child('F2', { kind: 'make', stage: 'built', milestones: { builtAt: NOW } }),
    ]);
    await world.work.move(F1, fanOut(['F2']), OWNER);

    // Act: built does not release it
    const built = await refusal(world.work.move(F1, clear, OWNER));
    // and neither does deleting the edge
    world.store.cards.set(F1, { ...stored(world, F1), dependsOn: [] });
    const undepended = await refusal(world.work.move(F1, clear, OWNER));
    world.store.cards.set('F2' as TaskId, child('F2', { kind: 'make', stage: 'done', milestones: { builtAt: NOW } }));
    const done = await world.work.move(F1, clear, OWNER);

    // Assert
    should(built.code).equal('blocked-by');
    should(built.message).containEql('&F2');
    should(undepended.code).equal('blocked-by');
    should(done.card.work?.discovery?.outcome).deepEqual({ outcome: 'clear' });
  });

  it('should let a fan-out end once its child ended without being done (dropped)', async () => {
    // Arrange
    const world = workWorld([discovering(), child('F2', { kind: 'act', stage: 'triage' })]);
    await world.work.move(F1, fanOut(['F2']), OWNER);
    world.store.cards.set('F2' as TaskId, child('F2', { kind: 'act', stage: 'dropped' }));

    // Act
    const ended = await world.work.move(F1, clear, OWNER);

    // Assert
    should(ended.card.work?.discovery?.outcome).deepEqual({ outcome: 'clear' });
  });

  it('should read a fan-out child with no work block as done once its lane is a closed one', async () => {
    // Arrange: F2 is an old task (no work block) in the closed lane
    const world = workWorld([discovering(), boardTask({ id: 'F2', parent: { id: F1 } })]);
    await world.work.move(F1, fanOut(['F2']), OWNER);
    const open = await refusal(world.work.move(F1, clear, OWNER));
    world.store.cards.set('F2' as TaskId, boardTask({ id: 'F2', parent: { id: F1 }, laneId: 'closed' }));

    // Act
    const closed = await world.work.move(F1, clear, OWNER);

    // Assert
    should(open.code).equal('blocked-by');
    should(closed.card.work?.discovery?.outcome).deepEqual({ outcome: 'clear' });
  });

  it('should accept a fan-out after the owner overrides the reverse wait (round 6)', async () => {
    const world = workWorld([discovering(), child('F2', { kind: 'act', stage: 'triage' })]);
    await world.board.act(
      'F2' as TaskId,
      {
        action: 'depend',
        task: { id: 'F1' },
        until: 'done-after',
        override: { reason: 'Child can run independently' },
      },
      OWNER,
    );

    const result = await world.work.move(F1, fanOut(['F2']), OWNER);

    should(result.card.work?.discovery?.outcome).deepEqual({ outcome: 'fanned-out', children: ['F2'] });
    should(stored(world, F1).dependsOn).containEql({ task: { id: 'F2' }, until: 'done-after', since: NOW });
  });

  it('should accept a fan-out after the reverse wait is explicitly freed (round 6)', async () => {
    const world = workWorld([
      discovering(),
      child(
        'F2',
        { kind: 'act', stage: 'triage' },
        {
          dependsOn: [{ task: { id: 'F1' }, until: 'done-after', freedAt: NOW }],
        },
      ),
    ]);

    const result = await world.work.move(F1, fanOut(['F2']), OWNER);

    should(result.card.work?.discovery?.outcome).deepEqual({ outcome: 'fanned-out', children: ['F2'] });
    should(stored(world, F1).dependsOn).containEql({ task: { id: 'F2' }, until: 'done-after', since: NOW });
  });

  it('should refuse a fan-out that closes a loop through tasks far from it, and write nothing (G3)', async () => {
    // Arrange: F3 waits on F4, F4 waits on F1; both are top-level, so F1 -> F2 -> F3 -> F4 -> F1 would be four tasks round
    const wait = (on: string) => [{ task: { id: on }, until: 'shipped' as const }];
    const world = workWorld([
      discovering(),
      child('F2', { kind: 'make', stage: 'work' }, { dependsOn: wait('F3') }),
      boardTask({ id: 'F3', dependsOn: wait('F4') }),
      boardTask({ id: 'F4', dependsOn: wait('F1') }),
    ]);

    // Act
    const error = await refusal(world.work.move(F1, fanOut(['F2']), OWNER));

    // Assert
    should(error.message).containEql('close a loop');
    should(stored(world, F1).dependsOn).deepEqual([]);
    should(stored(world, F1).work?.discovery?.outcome).equal(null);
  });

  it('should write a fan-out inside the board dependency section and settle the queue after it, never nested', async () => {
    // Arrange: a section that waits for itself, as the daemon's does, so a nested take is a deadlock, not a pass
    const world = workWorld([discovering(), child('F2', { kind: 'act', stage: 'triage' })]);
    const held = new Set<string>();
    const sections: string[] = [];
    world.ports.serial.run = (async (key: string, work: () => Promise<unknown>) => {
      if (held.has(key)) throw new Error(`deadlock: ${key} is taken inside itself`);
      held.add(key);
      sections.push(key);
      try {
        return await work();
      } finally {
        held.delete(key);
      }
    }) as typeof world.ports.serial.run;

    // Act
    await world.work.move(F1, { stage: 'parked' }, OWNER);
    const plain = sections.filter(key => key === 'board:dependencies').length;
    sections.length = 0;
    world.store.cards.set(F1, discovering());
    await world.work.move(F1, fanOut(['F2']), OWNER);

    // Assert: the plain move settles once after its write; the fan-out takes the section for its write, then settles once
    should(plain).equal(1);
    should(sections.filter(key => key === 'board:dependencies').length).equal(2);
    should(stored(world, F1).dependsOn.map(each => each.task.id)).deepEqual(['F2']);
  });

  it('should make the mitigation an act whatever its triage says, and hold the parent on it without any edge (G4)', async () => {
    // Arrange
    const world = workWorld([boardTask({ title: 'Login is down' })]);
    await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);

    // Act: the child is triaged as a make; the edge is deleted; the child is moved as far as an act goes
    await world.work.triage(F2, { triage: triage({ kind: 'make' }) }, LEAD);
    world.store.cards.set(F1, { ...stored(world, F1), dependsOn: [] });
    const heldOnOrigin = await refusal(world.work.move(F1, { stage: 'spec' }, OWNER));
    await world.work.move(F2, { stage: 'spec' }, LEAD);
    approveSpec(world, F2);
    await world.work.move(F2, { stage: 'work' }, LEAD);
    const asBuilt = await refusal(world.work.move(F2, { stage: 'built' }, LEAD));
    world.store.cards.set(F2, {
      ...stored(world, F2),
      work: { ...(stored(world, F2).work as WorkBlock), stage: 'done' },
    });
    const released = await world.work.move(F1, { stage: 'spec' }, LEAD);

    // Assert
    should(stored(world, F2).work?.kind).equal('act');
    should(stored(world, F2).work?.triage?.kind).equal('act');
    should(stored(world, F2).history.find(event => event.type === 'triaged')).containEql({ kind: 'act' });
    should(heldOnOrigin.code).equal('blocked-by');
    should(heldOnOrigin.message).containEql('mitigation &F2');
    should(asBuilt.message).containEql('milestones of a make task, not of act');
    should(released.card.work?.stage).equal('spec');
  });

  it('should hold a vague task out of spec until its scoping child is done, edge or no edge (G5)', async () => {
    // Arrange: the reviewer's case: a vague goal with a blocking assumption; triage makes the scoping child
    const goal = triage({
      clarity: clarity({ doneCheckable: false, noBlockingUnknowns: false }, true),
      assumptions: [{ text: 'Goal is unknown', blocking: true }],
      discovery: ['scoping'],
    });
    const settle: WorkStageRequest = {
      stage: 'spec',
      discovery: { outcome: { outcome: 'clear' }, settle: ['Goal is unknown'], add: [] },
    };
    const world = workWorld(scopedBefore(goal));
    await world.work.move(F1, { stage: 'discovery' }, LEAD);
    world.store.cards.set(F1, { ...stored(world, F1), dependsOn: [] });

    // Act
    const cleared = await refusal(world.work.move(F1, settle, OWNER));
    const recorded = await refusal(
      world.work.move(F1, { stage: 'discovery', discovery: settle.discovery as never }, LEAD),
    );
    world.store.cards.set(F2, {
      ...stored(world, F2),
      work: { ...(stored(world, F2).work as WorkBlock), stage: 'done' },
    });
    const moved = await world.work.move(F1, settle, LEAD);

    // Assert
    should(cleared.code).equal('blocked-by');
    should(cleared.message).containEql('scoping &F2');
    should(recorded.code).equal('blocked-by');
    should(moved.card.work?.stage).equal('spec');
  });

  it('should refuse a move on a tracked entry that disagrees with triage about whether it blocks (G6)', async () => {
    // Arrange: triage says the unknown blocks, the tracked list says it does not
    const world = workWorld([
      boardTask({
        work: {
          kind: 'make',
          stage: 'discovery',
          triage: partly,
          discovery: {
            outcome: null,
            assumptions: [{ text: 'the queue is the cause', blocking: false, status: 'open' }],
          },
        },
      }),
    ]);

    // Act
    const error = await refusal(world.work.move(F1, { stage: 'spec' }, OWNER));
    const the = stored(world, F1);
    world.store.cards.set(F1, {
      ...the,
      work: {
        ...(the.work as WorkBlock),
        triage: { ...partly, assumptions: [{ text: 'the queue is the cause', blocking: false }] },
        discovery: { outcome: null, assumptions: [{ text: 'the queue is the cause', blocking: true, status: 'open' }] },
      },
    });
    const other = await refusal(world.work.move(F1, { stage: 'parked' }, OWNER));

    // Assert
    should(error.message).containEql(
      'tracks "the queue is the cause" as not blocking but triage raised it as blocking',
    );
    should(other.message).containEql('as blocking but triage raised it as not blocking');
  });
});

describe('WorkService: a replay returns the stored response (G7)', () => {
  it('should answer a stage replay with the stage it first answered, after a later move', async () => {
    // Arrange
    const world = workWorld([{ ...boardTask(), work: { kind: 'make', stage: 'triage', triage: triage() } }]);
    const first = await world.work.move(F1, { stage: 'spec' }, OWNER, 'A');
    approveSpec(world, F1);
    await world.work.move(F1, { stage: 'work' }, OWNER);

    // Act
    const again = await world.work.move(F1, { stage: 'spec' }, OWNER, 'A');

    // Assert
    should(first.card.work?.stage).equal('spec');
    should(again.card.work?.stage).equal('spec');
    should(stored(world, F1).work?.stage).equal('work');
  });

  it('should answer a triage replay with the card as it was first answered', async () => {
    // Arrange
    const world = workWorld([boardTask({ title: 'Login is down' })]);
    await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD, 'T');
    const moved = { ...stored(world, F1), title: 'Changed later' };
    world.store.cards.set(F1, moved);

    // Act
    const again = await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD, 'T');

    // Assert
    should(again.card.title).equal('Login is down');
    should(again.made).deepEqual([{ id: 'F2' }]);
  });

  it('should never rebuild an answer from the task as it stands: a row with no readable response is unavailable', async () => {
    // Arrange: the request row holds no response (a small answer, or none)
    const world = workWorld([boardTask()]);
    await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD, 'S');
    const real = world.store.replayed.bind(world.store);
    let answer: unknown;
    world.store.replayed = async stamp => {
      const seen = await real(stamp);
      return seen === undefined ? undefined : { answer };
    };

    // Act / Assert: no matter what the row holds instead of the response, the task as it stands is not read to make one up
    for (answer of [{ route: 'mitigate-first', made: ['F2'] }, undefined, { response: { card: 'no' } }]) {
      const error = await refusalOrError(world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD, 'S'));
      should(error).be.instanceOf(BoardUnavailableError);
    }
  });

  it('should store the response INSIDE the write: the request row holds exactly what the first request was given', async () => {
    // Arrange
    const world = workWorld([{ ...boardTask(), work: { kind: 'make', stage: 'triage', triage: triage() } }]);
    const stamped: unknown[] = [];
    const real = world.store.write.bind(world.store);
    world.store.write = async (id, decide, stamp, options) => {
      const done = await real(id, decide, stamp, options);
      if (stamp !== undefined) stamped.push((await world.store.replayed(stamp))?.answer);
      return done;
    };

    // Act
    const first = await world.work.move(F1, { stage: 'spec' }, OWNER, 'A');

    // Assert: the row was complete the moment the write returned, with no step after it
    should(stamped).deepEqual([{ response: JSON.parse(JSON.stringify(first)) }]);
  });

  it('should answer a twin that commits between the replay probe and the checks, not refuse it', async () => {
    // Arrange: the first probe of the second call sees nothing, as if the twin had not committed yet
    const world = workWorld([boardTask({ title: 'Login is down' })]);
    const request = { triage: triage({ emergency: true }) };
    const first = await world.work.triage(F1, request, LEAD, 'twin');
    const real = world.store.replayed.bind(world.store);
    let probes = 0;
    world.store.replayed = async stamp => (probes++ === 0 ? undefined : await real(stamp));

    // Act: without the second probe this is "work was made under it"
    const again = await world.work.triage(F1, request, LEAD, 'twin');

    // Assert
    should(again.route).equal(first.route);
    should(again.made).deepEqual(first.made);
    should([...world.store.cards.keys()].toSorted()).deepEqual(['F1', 'F2']);
  });

  it('should still refuse when no twin answered', async () => {
    // Arrange
    const world = workWorld([boardTask()]);

    // Act
    const error = await refusal(world.work.triage(F1, { triage: triage() }, STRANGER, 'nobody'));

    // Assert
    should(error.code).equal('forbidden');
  });
});

describe('WorkService: every answer is the response the write stored, whatever happens after the commit (round 5)', () => {
  /** Holds the FIRST `afterWrite` (what follows a commit, before the original answers) until `release` is called. */
  const pausedAfterCommit = (world: ReturnType<typeof workWorld>) => {
    const real = world.board.afterWrite.bind(world.board);
    let release = (): void => undefined;
    let reached = (): void => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    const arrived = new Promise<void>(resolve => (reached = resolve));
    let first = true;
    world.board.afterWrite = async (...args) => {
      if (first) {
        first = false;
        reached();
        await held;
      }
      return await real(...args);
    };
    return { arrived, release };
  };

  it('should answer spec to the original AND to a concurrent replay while another request moves the task to work (paused at the commit)', async () => {
    // Arrange
    const world = workWorld([{ ...boardTask(), work: { kind: 'make', stage: 'triage', triage: triage() } }]);
    const pause = pausedAfterCommit(world);
    const original = world.work.move(F1, { stage: 'spec' }, OWNER, 'A');
    await pause.arrived;

    // Act: A is committed and not yet answered; the task moves on; A is asked again, and then the original is let go
    approveSpec(world, F1);
    await world.work.move(F1, { stage: 'work' }, OWNER, 'B');
    const replay = await world.work.move(F1, { stage: 'spec' }, OWNER, 'A');
    pause.release();
    const answered = await original;

    // Assert
    should(replay.card.work?.stage).equal('spec');
    should(answered.card.work?.stage).equal('spec');
    should(JSON.parse(JSON.stringify(replay))).deepEqual(JSON.parse(JSON.stringify(answered)));
    should(stored(world, F1).work?.stage).equal('work');
  });

  it('should answer the emergency triage the same way: the original, a concurrent replay and a later replay all give its own card and child', async () => {
    // Arrange
    const world = workWorld([boardTask({ title: 'Login is down' })]);
    const pause = pausedAfterCommit(world);
    const request = { triage: triage({ emergency: true }) };
    const original = world.work.triage(F1, request, LEAD, 'T');
    await pause.arrived;

    // Act: the task is renamed and its mitigation finished; the same request comes again, then the original answers
    world.store.cards.set(F1, { ...stored(world, F1), title: 'Changed later' });
    world.store.cards.set(F2, { ...stored(world, F2), title: 'Changed too' });
    const replay = await world.work.triage(F1, request, LEAD, 'T');
    pause.release();
    const answered = await original;
    const later = await world.work.triage(F1, request, LEAD, 'T');

    // Assert
    for (const answer of [replay, answered, later]) {
      should(answer.card.title).equal('Login is down');
      should(answer.route).equal('mitigate-first');
      should(answer.made).deepEqual([{ id: 'F2' }]);
    }
    should(JSON.parse(JSON.stringify(replay))).deepEqual(JSON.parse(JSON.stringify(answered)));
  });

  it('should answer the stage a replay asked for after a SEQUENTIAL later move too (round 2 probe)', async () => {
    // Arrange
    const world = workWorld([{ ...boardTask(), work: { kind: 'make', stage: 'triage', triage: triage() } }]);
    const first = await world.work.move(F1, { stage: 'spec' }, OWNER, 'A');
    approveSpec(world, F1);
    await world.work.move(F1, { stage: 'work' }, OWNER);

    // Act
    const again = await world.work.move(F1, { stage: 'spec' }, OWNER, 'A');

    // Assert
    should(JSON.parse(JSON.stringify(again))).deepEqual(JSON.parse(JSON.stringify(first)));
  });
});

describe('WorkService: standing is judged on the row the write holds (round 11)', () => {
  /** The task changes hands after the request read it and before its write ran: a ferret reassigned away in between. */
  const reassignedBeforeWrite = (world: ReturnType<typeof workWorld>): void => {
    const write = world.store.write.bind(world.store);
    world.store.write = (async (...args: Parameters<typeof write>) => {
      world.store.cards.set(F1, { ...stored(world, F1), owner: 'someone-else', assignee: 'someone-else' });
      return await write(...args);
    }) as typeof world.store.write;
  };

  it('should refuse a triage by a ferret the task was reassigned away from, and write nothing', async () => {
    // Arrange
    const world = workWorld([boardTask()], { helpers: DIRECTORY });
    reassignedBeforeWrite(world);

    // Act
    const error = await refusal(world.work.triage(F1, { triage: triage() }, LEAD));

    // Assert
    should(error.code).equal('forbidden');
    should(stored(world, F1).work?.stage).equal('triage');
  });

  it('should refuse a stage move by a ferret the task was reassigned away from, and write nothing', async () => {
    // Arrange
    const world = workWorld([{ ...boardTask(), work: { kind: 'make', stage: 'triage', triage: triage() } }], {
      helpers: DIRECTORY,
    });
    reassignedBeforeWrite(world);

    // Act
    const error = await refusal(world.work.move(F1, { stage: 'spec' }, LEAD));

    // Assert
    should(error.code).equal('forbidden');
    should(stored(world, F1).work?.stage).equal('triage');
  });
});

describe('WorkService: an archived project takes no Work write (round 5)', () => {
  const NAME = 'Old project';
  const archived = (): Promise<string | undefined> => Promise.resolve(NAME);

  it('should refuse an emergency triage on an archived board and make no child', async () => {
    // Arrange
    const world = workWorld([boardTask()], { archived });

    // Act
    const error = await refusal(world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD));

    // Assert
    should(error.code).equal('forbidden');
    should(error.message).containEql('Old project is archived');
    should([...world.store.cards.keys()]).deepEqual(['F1']);
    should(stored(world, F1).work?.stage).equal('triage');
  });

  it('should refuse a stage move, a fan-out and a replayed request on an archived board', async () => {
    // Arrange
    const world = workWorld(
      [
        { ...boardTask(), work: { kind: 'make', stage: 'triage', triage: triage() } },
        boardTask({ id: 'F3', parent: { id: F1 } }),
      ],
      { archived },
    );

    // Act
    const moved = await refusal(world.work.move(F1, { stage: 'spec' }, OWNER));
    const fanned = await refusal(
      world.work.move(
        F1,
        {
          stage: 'discovery',
          discovery: { outcome: { outcome: 'fanned-out', children: ['F3'] }, settle: [], add: [] },
        },
        OWNER,
      ),
    );

    // Assert
    should(moved.code).equal('forbidden');
    should(fanned.code).equal('forbidden');
    should(stored(world, F1).work?.stage).equal('triage');
    should(stored(world, F1).dependsOn).deepEqual([]);
  });

  it('should write on a board that is not archived', async () => {
    // Arrange
    const world = workWorld([boardTask()], { archived: () => Promise.resolve(undefined) });

    // Act
    const answer = await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);

    // Assert
    should(answer.made).deepEqual([{ id: 'F2' }]);
  });
});

// 3492 train 1: the waits a triage and a fan-out write are the block kind done-after (3487's block kinds). A find-out is never
// built, so a build-after wait (what `shipped` reads as) on one reads DANGLING once it is done and never frees the parent.
describe('the waits a parent holds on what its triage and discovery made', () => {
  const waits = (world: ReturnType<typeof workWorld>, id: TaskId) => {
    const index = new BoardIndex([...world.store.cards.values()], MACHINE);
    const parent = stored(world, id);
    return { held: blockedBy(parent, index), dangling: danglingBy(parent, index) };
  };
  const finish = (world: ReturnType<typeof workWorld>, id: TaskId, work: Partial<WorkBlock>): void => {
    const child = stored(world, id);
    world.store.cards.set(id, { ...child, work: { ...(child.work as WorkBlock), ...work } });
  };

  it('should hold a parent on its scoping find-out until the find-out is done, and then free it (never dangling)', async () => {
    // Arrange
    const world = workWorld(scopedBefore());

    // Act
    const before = waits(world, F1);
    finish(world, F2, { stage: 'done' });
    const after = waits(world, F1);

    // Assert
    should(stored(world, F2).work?.kind).equal('find-out');
    should(stored(world, F1).dependsOn).deepEqual([{ task: { id: 'F2' }, until: 'done-after', since: NOW }]);
    should(before.held).deepEqual([{ id: 'F2' }]);
    should(before.dangling).deepEqual([]);
    should(after.held).deepEqual([]);
    should(after.dangling).deepEqual([]);
  });

  it('should hold a parent on its mitigation until the mitigation is done, and then free it (never dangling)', async () => {
    // Arrange
    const world = workWorld([boardTask({ title: 'Login is down' })]);
    await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);

    // Act
    const before = waits(world, F1);
    finish(world, F2, { stage: 'done' });
    const after = waits(world, F1);

    // Assert
    should(stored(world, F2).work?.kind).equal('act');
    should(stored(world, F1).dependsOn).deepEqual([{ task: { id: 'F2' }, until: 'done-after', since: NOW }]);
    should(before.held).deepEqual([{ id: 'F2' }]);
    should(after.held).deepEqual([]);
    should(after.dangling).deepEqual([]);
  });

  it('should hold a fanned-out parent on each find-out child until each is done, and then free it (never dangling)', async () => {
    // Arrange
    const child = (id: string): Task =>
      workTask({ kind: 'find-out', stage: 'triage' }, { id: id as TaskId, parent: { id: F1 } });
    const world = workWorld([
      workTask(
        {
          stage: 'discovery',
          triage: partly,
          discovery: {
            outcome: null,
            assumptions: partly.assumptions.map(each => ({ ...each, status: 'open' as const })),
          },
        },
        { id: F1 },
      ),
      child('F3'),
      child('F4'),
    ]);
    await world.work.move(
      F1,
      {
        stage: 'discovery',
        discovery: { outcome: { outcome: 'fanned-out', children: ['F3', 'F4'] }, settle: [], add: [] },
      },
      OWNER,
    );

    // Act
    const before = waits(world, F1);
    finish(world, F3, { stage: 'done' });
    const half = waits(world, F1);
    finish(world, F4, { stage: 'done' });
    const after = waits(world, F1);

    // Assert
    should(stored(world, F1).dependsOn.map(each => each.until)).deepEqual(['done-after', 'done-after']);
    should(before.held).deepEqual([{ id: 'F3' }, { id: 'F4' }]);
    should(half.held).deepEqual([{ id: 'F4' }]);
    should(half.dangling).deepEqual([]);
    should(after.held).deepEqual([]);
    should(after.dangling).deepEqual([]);
  });
});

describe('a triage that calls for a plan', () => {
  const small = { triage: triage() };

  it('should stand where it is while its design is not agreed: the triage is kept, nothing moves it', async () => {
    const asked: string[] = [];
    const world = workWorld([boardTask({ id: F1 })], {
      designGo: async (_task, to) => {
        asked.push(to);
        throw new BoardError('blocked-by', 'the design is not agreed yet');
      },
    });

    const answer = await world.work.triage(F1, small, LEAD);

    should(asked).eql(['spec']);
    should(answer.card.work.stage).equal('triage');
    should(stored(world, F1).work.triage?.size).equal('small');
    should(stored(world, F1).history.map(event => event.type)).eql(['created', 'triaged']);
  });

  it('should leave the task in the focus of the ferret that triaged it: what it does next is read by it', async () => {
    const world = workWorld([boardTask({ id: F1 })]);

    await world.work.triage(F1, small, LEAD);

    should(await world.ports.focus.focusOf('lead')).eql({ id: F1 });
    should(stored(world, F1).assignee).be.null();
  });

  it('should answer whoever says the spec stage by hand after it that it stands there already, and write nothing', async () => {
    const world = workWorld([boardTask({ id: F1 })]);
    await world.work.triage(F1, small, LEAD);
    const before = stored(world, F1);
    const says = async (caller: BoardCaller) =>
      await world.work.move(F1, { stage: 'spec', reason: 'it is clear' }, caller);

    const owner = await says(OWNER);
    const ferret = await says(LEAD);

    should(owner.next).equal('&F1 stands at its spec already: write its plan.');
    should(ferret.next).equal('&F1 is at spec already: nothing was changed.');
    should([owner, ferret].map(answer => answer.card.work.stage)).eql(['spec', 'spec']);
    should(stored(world, F1)).eql(before);
  });
});
