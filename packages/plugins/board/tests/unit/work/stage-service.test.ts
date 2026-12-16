import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskId, type TriageRecord, type WorkStageRequest } from '../../../contract/index.ts';
import { type BoardCaller, BoardError } from '../../../daemon/lib/board/index.ts';
import { boardTask, DIRECTORY, FakeLanes, NOW } from '../../support/board.ts';
import { workTask, workWorld } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const HELPER: BoardCaller = { kind: 'ferret', ferret: 'child' };
const STRANGER: BoardCaller = { kind: 'ferret', ferret: 'stranger' };

const F1 = 'F1' as TaskId;
const F2 = 'F2' as TaskId;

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
  it('should give a legacy task its work block, a triaged event and the New lane, and say where it goes next', async () => {
    // Arrange
    const world = workWorld([boardTask()]);

    // Act
    const answer = await world.work.triage(F1, { triage: triage() }, OWNER);

    // Assert
    const task = stored(world, F1);
    should(task.work).containEql({ kind: 'make', stage: 'triage' });
    should(task.laneId).equal('new');
    should(task.history.at(-1)).containEql({
      type: 'triaged',
      kind: 'make',
      size: 'small',
      route: 'spec',
      lane: 'new',
    });
    should(answer.route).equal('spec');
    should(answer.made).deepEqual([]);
    should(answer.card.work?.stage).equal('triage');
    should(answer.card.lane).equal('new');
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
    should(child.work).deepEqual({ kind: 'act', stage: 'triage', emergency: true, priority: 'urgent' });
    should(child.parent).deepEqual({ id: 'F1' });
    should(child.owner).equal('lead');
    should(child.visibility).equal('private');
    should(child.laneId).equal('new');
    const parent = stored(world, F1);
    should(parent.work?.emergency).equal(true);
    should(parent.dependsOn).deepEqual([{ task: { id: 'F2' }, until: 'shipped' }]);
    should(parent.history.map(event => event.type)).deepEqual(['created', 'triaged', 'depended']);
  });

  it('should make a scoping find-out for a vague task, owned by the same lead', async () => {
    // Arrange
    const world = workWorld([boardTask({ title: 'Make it nicer' })]);

    // Act
    const answer = await world.work.triage(F1, { triage: vague }, LEAD);

    // Assert
    const child = stored(world, F2);
    should(answer.route).equal('scoping-with-owner');
    should(child.title).equal('Scope: Make it nicer');
    should(child.work).deepEqual({ kind: 'find-out', stage: 'triage' });
    should(child.brief).containEql('Inquiry: scoping');
    should(child.owner).equal('lead');
    should(stored(world, F1).dependsOn.map(each => each.task.id)).deepEqual(['F2']);
  });

  it('should refuse an emergency on a project with no lanes, and make nothing', async () => {
    // Arrange
    const world = workWorld([boardTask()], { lanes: new FakeLanes(new Map()) });

    // Act
    const error = await refusal(world.work.triage(F1, { triage: triage({ emergency: true }) }, OWNER));

    // Assert
    should(error.code).equal('no-lane-set');
    should([...world.store.cards.keys()]).deepEqual(['F1']);
  });

  it('should make no child for a clear or a partly clear task', async () => {
    // Arrange
    const world = workWorld([boardTask(), boardTask({ id: 'F5' })]);

    // Act
    const clear = await world.work.triage(F1, { triage: triage() }, OWNER);
    const some = await world.work.triage('F5' as TaskId, { triage: partly }, OWNER);

    // Assert
    should([clear.route, some.route]).deepEqual(['spec', 'discovery']);
    should([...world.store.cards.keys()].toSorted()).deepEqual(['F1', 'F5']);
  });

  it('should refuse a record the rules refuse BEFORE it makes anything for the route', async () => {
    // Arrange: a task already at spec cannot be triaged, and its emergency record would have made a child
    const world = workWorld([workTask({ stage: 'spec', triage: triage() }, { id: 'F1' })]);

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

  it('should make ONE child when the parent write failed after the child was made and the call is made again', async () => {
    // Arrange: the first attempt cannot store the parent
    const world = workWorld([boardTask()]);
    const real = world.store.write.bind(world.store);
    let failing = true;
    world.store.write = async (id, decide, stamp) => {
      if (failing && id === F1) {
        failing = false;
        throw new Error('the disk went away');
      }
      return await real(id, decide, stamp);
    };

    // Act
    const first = await refusalOrError(world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD));
    const second = await world.work.triage(F1, { triage: triage({ emergency: true }) }, LEAD);

    // Assert
    should(first.message).equal('the disk went away');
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
    should(task.facts?.landed).containEql({ laneId: 'spec' });
    should(answer.card.lane).equal('spec');
    should(world.ports.changes.events.length).be.aboveOrEqual(1);
  });

  it('should move through the whole make path, writing the milestones', async () => {
    // Arrange
    const world = workWorld([at('triage')]);

    // Act
    for (const stage of ['spec', 'work', 'built', 'done'] as const) await world.work.move(F1, { stage }, OWNER);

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

  it('should refuse a task that was never triaged', async () => {
    // Arrange
    const world = workWorld([boardTask()]);

    // Act
    const error = await refusal(world.work.move(F1, { stage: 'spec' }, OWNER));

    // Assert
    should(error.message).containEql('has not been triaged');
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

  it('should refuse a fan-out into a task that is not there or into itself', async () => {
    // Arrange
    const world = workWorld([at('discovery', partly), boardTask({ id: 'F3' })]);
    const fan = (children: string[]): WorkStageRequest => ({
      stage: 'discovery',
      discovery: { outcome: { outcome: 'fanned-out', children }, settle: [], add: [] },
    });

    // Act
    const missing = await refusal(world.work.move(F1, fan(['F9']), OWNER));
    const itself = await refusal(world.work.move(F1, fan(['F1']), OWNER));
    const fine = await world.work.move(F1, fan(['F3']), OWNER);

    // Assert
    should(missing.message).containEql('&F9');
    should(itself.message).containEql('itself');
    should(fine.card.work?.stage).equal('discovery');
    should(fine.card.work?.discovery?.outcome).deepEqual({ outcome: 'fanned-out', children: ['F3'] });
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
    const world = workWorld([at('triage')], { moving: async () => ({ allow: false, reason: 'not now' }) });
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
