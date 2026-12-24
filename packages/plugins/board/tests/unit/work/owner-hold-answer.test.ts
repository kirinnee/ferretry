import { describe, it } from 'bun:test';
import should from 'should';
import {
  type Task,
  type TaskId,
  type TriageRecord,
  type WorkBlock,
  WorkHoldRequestSchema,
  requiredSections,
  triageDepth,
  workSpecOf,
} from '../../../contract/index.ts';
import { type BoardCaller, BoardError } from '../../../daemon/lib/board/index.ts';
import manifest from '../../../manifest.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

/**
 * The owner's answer to a stop the rounds made (`POST /v1/board/tasks/:taskId/hold`): one guarded write that acts only on
 * the stop he saw, clears the hold with the move, and answers a stale or second press "already answered" without writing.
 */
const ASK = 'loops.trip:F12:g1:3';
const NEWER = 'loops.trip:F12:g1:4';
const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const WORDS = 'The same needs stayed open (same-needs-open)';
const trip = { stage: 'stalled', words: WORDS, ask: ASK } as const;
const approved = workSpecOf({
  version: 2,
  markdown: '## Goal\n\nit is said\n',
  approved: { via: 'owner', at: NOW, by: 'owner' },
});

/** F12, a make task at work with an approved spec, held by `lead`. */
const make = (work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  boardTask({
    id: 'F12',
    owner: 'lead',
    assignee: 'lead',
    work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }), spec: approved, ...work },
    ...over,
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

const stored = (world: ReturnType<typeof workWorld>, id = 'F12'): Task => {
  const task = world.store.cards.get(id as TaskId);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};

/** A world whose F12 the breaker already stalled under the owner hold for `ASK`. */
const held = async (tasks: readonly Task[] = [make()]) => {
  const world = workWorld(tasks);
  await world.rounds.tripped('F12' as TaskId, trip);
  return world;
};

const F12 = 'F12' as TaskId;

describe('each choice on a stop moves the task and clears the hold in one write', () => {
  it('should send more rounds back to work, clear the hold and put the choice in the history', async () => {
    const world = await held();

    const answer = await world.work.hold(F12, { ask: ASK, choice: 'more-rounds' }, OWNER);

    should(stored(world).work.stage).equal('work');
    should(stored(world).work.ownerHold).be.undefined();
    should(answer.card.id).equal('F12');
    should(stored(world).history.at(-1)).containEql({
      type: 'staged',
      from: 'stalled',
      to: 'work',
      reason: 'more rounds',
    });
  });

  it('should park a new spec with no hold, and keep his words and "new spec" in the history', async () => {
    const world = await held();

    await world.work.hold(F12, { ask: ASK, choice: 'new-spec', words: 'the goal was wrong' }, OWNER);

    should(stored(world).work.stage).equal('parked');
    should(stored(world).work.ownerHold).be.undefined();
    const last = stored(world).history.at(-1);
    should(last).containEql({ type: 'staged', to: 'parked' });
    should(JSON.stringify(last)).containEql('new spec: the goal was wrong');
  });

  it('should drop the task and clear the hold in that same write', async () => {
    const world = await held();

    await world.work.hold(F12, { ask: ASK, choice: 'drop' }, OWNER);

    should(stored(world).work.stage).equal('dropped');
    should(stored(world).work.ownerHold).be.undefined();
    should(stored(world).dropped).not.be.null();
    should(stored(world).history.at(-1)).containEql({ type: 'dropped', reason: 'drop' });
  });

  it('should carry his words into more rounds and drop too', async () => {
    const world = await held([make(), make({}, { id: 'F13' })]);
    await world.rounds.tripped('F13' as TaskId, { ...trip, ask: 'loops.trip:F13:g1:3' });

    await world.work.hold(F12, { ask: ASK, choice: 'more-rounds', words: 'try the smaller plan' }, OWNER);
    await world.work.hold(
      'F13' as TaskId,
      { ask: 'loops.trip:F13:g1:3', choice: 'drop', words: 'not worth it' },
      OWNER,
    );

    should(JSON.stringify(stored(world).history.at(-1))).containEql('more rounds: try the smaller plan');
    should(JSON.stringify(stored(world, 'F13').history.at(-1))).containEql('drop: not worth it');
  });
});

describe('a press on a stop that is no longer the current one is already answered', () => {
  it('should refuse a stale ask with 409-class words and write nothing', async () => {
    const world = await held();
    await world.rounds.tripped(F12, { ...trip, ask: NEWER });
    const before = stored(world);

    const error = await refusal(world.work.hold(F12, { ask: ASK, choice: 'drop' }, OWNER));

    should(error.code).equal('version-conflict');
    should(error.message).containEql('already answered');
    should(stored(world)).deepEqual(before);
    should(stored(world).work.ownerHold?.ask).equal(NEWER);
  });

  it('should answer the first of two presses and refuse the second, even for another choice', async () => {
    const world = await held();

    await world.work.hold(F12, { ask: ASK, choice: 'more-rounds' }, OWNER, 'first-device');
    const after = stored(world);
    const second = await refusal(world.work.hold(F12, { ask: ASK, choice: 'drop' }, OWNER, 'second-device'));

    should(second.code).equal('version-conflict');
    should(second.message).containEql('already answered');
    should(stored(world)).deepEqual(after);
    should(stored(world).work.stage).equal('work');
  });

  it('should refuse a task at work, a stalled task with no hold, and a task that failed on its deadline', async () => {
    const world = workWorld([
      make(),
      make({ stage: 'stalled', resumeTo: 'work' }, { id: 'F13' }),
      make({ stage: 'failed' }, { id: 'F14' }),
    ]);

    for (const id of ['F12', 'F13', 'F14']) {
      const before = stored(world, id);
      const error = await refusal(world.work.hold(id as TaskId, { ask: ASK, choice: 'more-rounds' }, OWNER));
      should(error.code).equal('version-conflict');
      should(error.message).containEql('already answered');
      should(stored(world, id)).deepEqual(before);
    }
  });
});

/** F12 stalled under the hold for `ASK`, then parked by its lead (a park keeps the hold). */
const parkedHeld = async (tasks: readonly Task[] = [make()]) => {
  const world = await held(tasks);
  await world.work.move(F12, { stage: 'parked', reason: 'later' }, LEAD);
  return world;
};

describe('a task its lead parked still holds the stop: the route accepts it like a stalled one', () => {
  it('should send more rounds from parked to work, with the hold gone', async () => {
    const world = await parkedHeld();
    should(stored(world).work.ownerHold?.ask).equal(ASK);

    await world.work.hold(F12, { ask: ASK, choice: 'more-rounds' }, OWNER);

    should(stored(world).work.stage).equal('work');
    should(stored(world).work.ownerHold).be.undefined();
    should(stored(world).history.at(-1)).containEql({
      type: 'staged',
      from: 'parked',
      to: 'work',
      reason: 'more rounds',
    });
  });

  it('should keep an open wait refusing more rounds from parked, and keep the hold', async () => {
    const blocker = boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
    const waiting = make({}, { dependsOn: [{ task: { id: 'F1' }, until: 'build-after' }] });
    const world = await parkedHeld([blocker, waiting]);
    const before = stored(world);

    const error = await refusal(world.work.hold(F12, { ask: ASK, choice: 'more-rounds' }, OWNER));

    should(error.code).equal('blocked-by');
    should(stored(world)).deepEqual(before);
  });

  it('should keep a parked task parked on a new spec, clear the hold and write one history event with his words', async () => {
    const world = await parkedHeld();
    const events = stored(world).history.length;

    await world.work.hold(F12, { ask: ASK, choice: 'new-spec', words: 'the goal was wrong' }, OWNER);

    should(stored(world).work.stage).equal('parked');
    should(stored(world).work.ownerHold).be.undefined();
    should(stored(world).history.length).equal(events + 1);
    const last = stored(world).history.at(-1);
    should(last).containEql({ type: 'staged', from: 'parked', to: 'parked' });
    should(JSON.stringify(last)).containEql('new spec: the goal was wrong');
  });

  it('should drop a parked task and clear the hold', async () => {
    const world = await parkedHeld();

    await world.work.hold(F12, { ask: ASK, choice: 'drop' }, OWNER);

    should(stored(world).work.stage).equal('dropped');
    should(stored(world).work.ownerHold).be.undefined();
  });

  it('should refuse a parked task whose hold is another ask, and write nothing', async () => {
    const world = await parkedHeld();
    const before = stored(world);

    for (const choice of ['more-rounds', 'new-spec', 'drop'] as const) {
      const error = await refusal(world.work.hold(F12, { ask: NEWER, choice }, OWNER));
      should(error.code).equal('version-conflict');
      should(error.message).containEql('already answered');
    }
    should(stored(world)).deepEqual(before);
  });

  it('should refuse a parked task that holds nothing', async () => {
    const world = workWorld([make({ stage: 'parked' })]);
    const before = stored(world);

    const error = await refusal(world.work.hold(F12, { ask: ASK, choice: 'drop' }, OWNER));

    should(error.message).containEql('already answered');
    should(stored(world)).deepEqual(before);
  });
});

describe('more rounds goes through the admission a person’s move to work has', () => {
  it('should refuse while a wait is open, say why, and keep the hold', async () => {
    const blocker = boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
    const waiting = make({}, { dependsOn: [{ task: { id: 'F1' }, until: 'build-after' }] });
    const world = await held([blocker, waiting]);
    const before = stored(world);

    const error = await refusal(world.work.hold(F12, { ask: ASK, choice: 'more-rounds' }, OWNER));

    should(error.code).equal('blocked-by');
    should(error.message).containEql('waits on');
    should(stored(world)).deepEqual(before);
    should(stored(world).work.ownerHold?.ask).equal(ASK);
  });

  it('should still let him park or drop a task that waits: only work needs the waits cleared', async () => {
    const blocker = boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
    const waiting = make({}, { dependsOn: [{ task: { id: 'F1' }, until: 'build-after' }] });
    const world = await held([blocker, waiting]);

    await world.work.hold(F12, { ask: ASK, choice: 'new-spec' }, OWNER);

    should(stored(world).work.stage).equal('parked');
    should(stored(world).work.ownerHold).be.undefined();
  });
});

describe('the same request id replays the first answer', () => {
  it('should answer the repeat with the first answer and write nothing more', async () => {
    const world = await held();

    const first = await world.work.hold(F12, { ask: ASK, choice: 'new-spec', words: 'start again' }, OWNER, 'req-1');
    const written = stored(world);
    const again = await world.work.hold(F12, { ask: ASK, choice: 'new-spec', words: 'start again' }, OWNER, 'req-1');

    should(again).deepEqual(first);
    should(stored(world)).deepEqual(written);
  });

  it('should still refuse a different request on the stop it answered', async () => {
    const world = await held();
    await world.work.hold(F12, { ask: ASK, choice: 'new-spec' }, OWNER, 'req-1');

    const error = await refusal(world.work.hold(F12, { ask: ASK, choice: 'new-spec' }, OWNER, 'req-2'));

    should(error.message).containEql('already answered');
  });
});

describe('only the owner answers, and the route says so', () => {
  it('should refuse a ferret caller, a lead included, and write nothing', async () => {
    const world = await held();
    const before = stored(world);

    const error = await refusal(world.work.hold(F12, { ask: ASK, choice: 'more-rounds' }, LEAD));

    should(error.code).equal('forbidden');
    should(stored(world)).deepEqual(before);
  });

  it('should declare the route a person’s, on fleet.use, audited as an act on a task, keyed for replay', () => {
    const route = manifest.actions.routes.find(each => each.key === 'POST /v1/board/tasks/:taskId/hold');

    should(route?.caller).equal('person');
    should(route?.minimum).equal('operator');
    should(route?.audit).containEql({ record: 'task.acted' });
    should(JSON.stringify(route?.capability)).containEql('fleet');
    should(JSON.stringify(route?.capability)).containEql('use');
  });

  it('should read exactly three choices, words that are not empty, and no other key', () => {
    should(WorkHoldRequestSchema.safeParse({ ask: ASK, choice: 'more-rounds' }).success).be.true();
    should(WorkHoldRequestSchema.safeParse({ ask: ASK, choice: 'new-spec', words: 'x' }).success).be.true();
    should(WorkHoldRequestSchema.safeParse({ ask: ASK, choice: 'split' }).success).be.false();
    should(WorkHoldRequestSchema.safeParse({ ask: ASK, choice: 'drop', words: '  ' }).success).be.false();
    should(WorkHoldRequestSchema.safeParse({ ask: ASK, choice: 'drop', extra: 1 }).success).be.false();
    should(WorkHoldRequestSchema.safeParse({ choice: 'drop' }).success).be.false();
  });
});

describe('after a new spec the lead can supersede', () => {
  const record: TriageRecord = triage();
  const markdown = [
    '# Spec',
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- keep it as it is [rule]' : 'something said',
      '',
    ]),
  ].join('\n');
  const task = (): Task =>
    boardTask({
      id: 'F12',
      askedBy: 'person',
      work: {
        kind: record.kind,
        stage: 'work',
        triage: record,
        topic: { ferret: 'lead', id: 'A7' },
        spec: workSpecOf({ version: 1, markdown, approved: { via: 'owner', at: NOW, by: 'owner' } }),
      },
    });

  it('should work on a task parked by new spec, and fail on one parked by a lead (which keeps the hold)', async () => {
    const kept = workWorld([task()]);
    await kept.rounds.tripped(F12, trip);
    await kept.work.move(F12, { stage: 'parked', reason: 'later' }, LEAD);
    should(stored(kept).work.ownerHold?.ask).equal(ASK);
    // today's failure: a held task cannot be put back at spec
    await should(kept.spec.supersede(F12, { words: 'a new plan' }, OWNER)).be.rejected();

    const world = workWorld([task()]);
    await world.rounds.tripped(F12, trip);
    await world.work.hold(F12, { ask: ASK, choice: 'new-spec', words: 'a new plan' }, OWNER);

    await world.spec.supersede(F12, { words: 'a new plan' }, OWNER);

    should(stored(world).work.stage).equal('spec');
    should(stored(world).work.ownerHold).be.undefined();
    should(stored(world).work.spec?.version).equal(2);
  });

  it('should work on a task its lead parked once the owner answered new spec on it', async () => {
    const world = workWorld([task()]);
    await world.rounds.tripped(F12, trip);
    await world.work.move(F12, { stage: 'parked', reason: 'later' }, LEAD);
    await world.work.hold(F12, { ask: ASK, choice: 'new-spec', words: 'a new plan' }, OWNER);
    should(stored(world).work.stage).equal('parked');

    await world.spec.supersede(F12, { words: 'a new plan' }, OWNER);

    should(stored(world).work.stage).equal('spec');
    should(stored(world).work.ownerHold).be.undefined();
    should(stored(world).work.spec?.version).equal(2);
  });
});
