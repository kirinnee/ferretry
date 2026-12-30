import { describe, it } from 'bun:test';
import should from 'should';
import {
  type Task,
  type TaskId,
  TRIPS_KEPT,
  type WorkBlock,
  WorkBlockSchema,
  workSpecOf,
} from '../../../contract/index.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { stagedWork } from '../../../daemon/lib/work/stage-rules.ts';
import { boardTask, DIRECTORY, NOW } from '../../support/board.ts';
import { named, rig, stageOf } from '../../support/work-plan-rig.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const SHA = 'a'.repeat(40);
const ASK = 'loops.trip:F12:g1:3';
const OWNER = { kind: 'owner' } as const;
const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const approved = (version: number) =>
  workSpecOf({ version, markdown: '## Goal\n\nit is said\n', approved: { via: 'owner', at: NOW, by: 'owner' } });

/** F12, a make task at work with spec version 2 approved, held by `lead`. */
const make = (work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  boardTask({
    id: 'F12',
    owner: 'lead',
    assignee: 'lead',
    work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }), spec: approved(2), ...work },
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

describe('a judged pass builds the task through the stage rules', () => {
  it('should move work to built, stamp the milestone and say which spec version it was judged under', async () => {
    const world = workWorld([make()]);

    const answer = await world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 });

    should(answer).deepEqual({ outcome: 'moved', stage: 'built' });
    should(stored(world).work.stage).equal('built');
    should(stored(world).work.milestones?.builtAt).be.a.String();
    should(JSON.stringify(stored(world).history.at(-1))).containEql('spec version 2');
  });

  it('should refuse a pass judged against a spec version the task no longer holds, and leave it at work', async () => {
    const world = workWorld([make()]);

    const error = await refusal(world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 1 }));

    should(error.message).containEql('judged spec version 1');
    should(error.message).containEql('holds version 2');
    should(stored(world).work.stage).equal('work');
  });

  it('should refuse when the spec has no approval now', async () => {
    const world = workWorld([make({ spec: workSpecOf({ version: 2, markdown: '## Goal\n\nx\n' }) })]);

    const error = await refusal(world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 }));

    should(error.message).containEql('no approved spec');
    should(stored(world).work.stage).equal('work');
  });

  it('should refuse while a build-after dependency is open, by the same words as any move', async () => {
    const blocker = boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
    const waiting = make({}, { dependsOn: [{ task: { id: 'F1' }, until: 'build-after' }] });
    const world = workWorld([blocker, waiting]);

    const error = await refusal(world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 }));

    should(error.code).equal('blocked-by');
    should(stored(world).work.stage).equal('work');
  });

  it('should refuse a task whose deadline has passed: it fails, it is not built', async () => {
    const world = workWorld([make({ deadline: '2020-01-01T00:00:00.000Z' })]);

    const error = await refusal(world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 }));

    should(error.message).containEql('deadline has passed');
    should(stored(world).work.stage).equal('work');
  });

  it('should answer already for a task someone built, and refuse a task that is not at work or not a make task', async () => {
    const world = workWorld([
      make({ stage: 'built' }),
      make({ stage: 'spec' }, { id: 'F13' }),
      make({ kind: 'act' }, { id: 'F14' }),
    ]);

    should(await world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 })).deepEqual({
      outcome: 'already',
      stage: 'built',
    });
    should((await refusal(world.rounds.passed('F13' as TaskId, { sha: SHA, specVersion: 2 }))).message).containEql(
      'at spec',
    );
    should((await refusal(world.rounds.passed('F14' as TaskId, { sha: SHA, specVersion: 2 }))).message).containEql(
      'only a make task',
    );
    should((await refusal(world.rounds.passed('F99' as TaskId, { sha: SHA, specVersion: 2 }))).code).equal('not-found');
    should((await refusal(world.rounds.passed('F12' as TaskId, { sha: 'nope', specVersion: 2 } as never))).code).equal(
      'invalid',
    );
  });
});

describe('a breaker trip stalls the task under a hold only the owner lifts', () => {
  const trip = { stage: 'stalled', words: 'The same needs stayed open (same-needs-open)', ask: ASK } as const;

  it('should stall the task, record the hold and the key of the owner question, and answer already the second time', async () => {
    const world = workWorld([make()]);

    const first = await world.rounds.tripped('F12' as TaskId, trip);
    const second = await world.rounds.tripped('F12' as TaskId, trip);

    should(first).deepEqual({ outcome: 'moved', stage: 'stalled' });
    should(second).deepEqual({ outcome: 'already', stage: 'stalled' });
    const work = stored(world).work;
    should(work.stage).equal('stalled');
    should(work.resumeTo).equal('work');
    should(work.ownerHold).containEql({ by: 'rounds', ask: ASK });
  });

  it('should refuse to stall a task that is not at work, and leave a deadline trip to the deadline sweep', async () => {
    const world = workWorld([
      make({ stage: 'built' }),
      make({}, { id: 'F13' }),
      make({ stage: 'failed' }, { id: 'F14' }),
    ]);

    should((await refusal(world.rounds.tripped('F12' as TaskId, trip))).message).containEql('only a task at work');
    should(
      (await refusal(world.rounds.tripped('F13' as TaskId, { ...trip, ask: 'loops.trip:F13:g1:3', stage: 'failed' })))
        .message,
    ).containEql('deadline sweep');
    should(stored(world, 'F13').work.stage).equal('work');
    should(
      await world.rounds.tripped('F14' as TaskId, { ...trip, ask: 'loops.trip:F14:g1:3', stage: 'failed' }),
    ).deepEqual({
      outcome: 'already',
      stage: 'failed',
    });
  });

  it('should refuse a trip it cannot read, a task that is not there and a task with no triage to move by', async () => {
    const world = workWorld([make({ triage: undefined })]);

    should((await refusal(world.rounds.tripped('F12' as TaskId, { ...trip, words: '' } as never))).code).equal(
      'invalid',
    );
    should((await refusal(world.rounds.tripped('F99' as TaskId, trip))).code).equal('not-found');
    should((await refusal(world.rounds.tripped('F12' as TaskId, trip))).message).containEql('no triage record');
    should(stored(world).work.stage).equal('work');
  });

  it('should be refused by a pass for a task with no triage record, by the same table', async () => {
    const world = workWorld([make({ triage: undefined })]);

    should((await refusal(world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 }))).message).containEql(
      'no triage record',
    );
  });

  it('should refuse a helper that moves it back to work, also after its lead parked it; the lead goes, and says what is missing', async () => {
    const CHILD = { kind: 'ferret', ferret: 'child' } as const;
    const world = workWorld([make({}, { assignee: 'child' })], { helpers: DIRECTORY });
    await world.rounds.tripped('F12' as TaskId, trip);

    const direct = await refusal(world.work.move('F12' as TaskId, { stage: 'work', reason: 'again' }, CHILD));
    should(direct.code).equal('blocked-by');
    should(direct.message).containEql('held for the owner');
    // parking keeps the hold: the way round it is closed too
    await world.work.move('F12' as TaskId, { stage: 'parked', reason: 'later' }, LEAD);
    should(stored(world).work.ownerHold).containEql({ ask: ASK });
    const resume = await refusal(world.work.move('F12' as TaskId, { stage: 'work', reason: 'again' }, CHILD));
    should(resume.code).equal('blocked-by');
    should(stored(world).work.stage).equal('parked');
    const moved = await world.work.move('F12' as TaskId, { stage: 'work', reason: 'again' }, LEAD);
    should(moved.next).containEql('without the owner’s answer to the stop of its loop');
    should(stored(world).work.stage).equal('work');
  });

  it('should let the owner send it back to work, which drops the hold, and let a lead drop the task', async () => {
    const world = workWorld([make(), make({}, { id: 'F13' })]);
    await world.rounds.tripped('F12' as TaskId, trip);
    await world.rounds.tripped('F13' as TaskId, { ...trip, ask: 'loops.trip:F13:g1:2' });

    await world.work.move('F12' as TaskId, { stage: 'work', reason: 'owner chose more rounds' }, OWNER);
    await world.board.act('F13' as TaskId, { action: 'drop', reason: 'owner chose drop' }, LEAD);

    should(stored(world).work.stage).equal('work');
    should(stored(world).work.ownerHold).be.undefined();
    should(stored(world, 'F13').dropped).not.be.null();
    should(stored(world, 'F13').work.stage).equal('dropped');
  });

  it('should keep the rule in the pure table: a held task needs the disposition to reach a phase', () => {
    const held = make({
      stage: 'stalled',
      resumeTo: 'work',
      ownerHold: { by: 'rounds', ask: ASK, since: NOW, words: 'x' },
    });

    should(stagedWork(held, { stage: 'work' }, NOW).ok).be.false();
    should(stagedWork(held, { stage: 'work' }, NOW, [], undefined, true).ok).be.true();
    const parked = stagedWork(held, { stage: 'parked' }, NOW);
    should(parked.ok).be.true();
    should(parked.ok && parked.value.work.ownerHold).containEql({ ask: ASK });
  });
});

describe('a trip is applied once, by its own key', () => {
  const trip = { stage: 'stalled', words: 'The same needs stayed open (same-needs-open)', ask: ASK } as const;

  it('should put the owner hold on a task that is already stalled for capacity, and keep it from the planner', async () => {
    const world = workWorld([make({ stage: 'stalled', resumeTo: 'work' })]);

    const answer = await world.rounds.tripped('F12' as TaskId, trip);

    should(answer).deepEqual({ outcome: 'moved', stage: 'stalled' });
    should(stored(world).work.stage).equal('stalled');
    should(stored(world).work.resumeTo).equal('work');
    should(stored(world).work.ownerHold).containEql({ by: 'rounds', ask: ASK });
    should(stored(world).work.roundTrips).deepEqual([ASK]);
  });

  it('should change nothing on a replay after the owner lifted the hold, and hold again for a NEW trip', async () => {
    const world = workWorld([make()]);
    await world.rounds.tripped('F12' as TaskId, trip);
    await world.work.move('F12' as TaskId, { stage: 'work', reason: 'owner chose more rounds' }, OWNER);
    const before = stored(world);

    const replay = await world.rounds.tripped('F12' as TaskId, trip);

    should(replay).deepEqual({ outcome: 'already', stage: 'work' });
    should(stored(world)).deepEqual(before);
    should(stored(world).work.ownerHold).be.undefined();
    const next = await world.rounds.tripped('F12' as TaskId, { ...trip, ask: 'loops.trip:F12:g2:1' });
    should(next).deepEqual({ outcome: 'moved', stage: 'stalled' });
    should(stored(world).work.roundTrips).deepEqual([ASK, 'loops.trip:F12:g2:1']);
  });

  it('should ignore a direct old trip after more than the retained keys and an owner resume', async () => {
    const world = workWorld([make()]);
    await world.rounds.tripped('F12' as TaskId, trip);
    for (let generation = 2; generation <= TRIPS_KEPT + 2; generation += 1)
      await world.rounds.tripped('F12' as TaskId, { ...trip, ask: `loops.trip:F12:g${String(generation)}:1` });
    await world.work.move('F12' as TaskId, { stage: 'work', reason: 'owner: more rounds' }, OWNER);
    const before = stored(world);
    should(await world.rounds.tripped('F12' as TaskId, trip)).deepEqual({ outcome: 'already', stage: 'work' });
    should(stored(world)).deepEqual(before);
    should(stored(world).work.ownerHold).be.undefined();
  });

  it('should order rounds within a generation numerically and refuse a key for another task', async () => {
    const world = workWorld([make()]);
    const ten = { ...trip, ask: 'loops.trip:F12:g1:10' };
    await world.rounds.tripped('F12' as TaskId, ten);
    const before = stored(world);
    should(await world.rounds.tripped('F12' as TaskId, trip)).deepEqual({ outcome: 'already', stage: 'stalled' });
    should(stored(world)).deepEqual(before);
    should(
      (await refusal(world.rounds.tripped('F12' as TaskId, { ...trip, ask: 'loops.trip:F13:g2:1' }))).message,
    ).containEql('another task');
    should((await refusal(world.rounds.tripped('F12' as TaskId, { ...trip, ask: 'arbitrary-key' }))).code).equal(
      'invalid',
    );
  });

  it('should hold for the current trip when an older trip is still held, and keep only the last keys', async () => {
    const world = workWorld([make()]);
    await world.rounds.tripped('F12' as TaskId, trip);
    await world.rounds.tripped('F12' as TaskId, { ...trip, ask: 'loops.trip:F12:g2:1' });

    should(stored(world).work.ownerHold?.ask).equal('loops.trip:F12:g2:1');
    for (let n = 0; n < TRIPS_KEPT + 2; n += 1)
      await world.rounds.tripped('F12' as TaskId, { ...trip, ask: `loops.trip:F12:g3:${String(n)}` });
    should(stored(world).work.roundTrips).have.length(TRIPS_KEPT);
    should(stored(world).work.roundTrips?.at(-1)).equal(`loops.trip:F12:g3:${String(TRIPS_KEPT + 1)}`);
  });
});

describe('the planner never resumes a task the rounds stopped', () => {
  it('should keep it stalled on a tick with a free slot, and resume the same task once the hold is gone', async () => {
    const hold = { by: 'rounds', ask: ASK, since: NOW, words: 'stopped' } as const;
    const r = rig([
      named('F1', { stage: 'stalled', resumeTo: 'work', ownerHold: hold }),
      named('F2', { stage: 'stalled', resumeTo: 'work' }),
    ]);

    const report = await r.planner.tick();

    should(report.resumed).deepEqual(['F2']);
    should(stageOf(r, 'F1')).equal('stalled');
    should(stageOf(r, 'F2')).equal('work');
  });
});

describe('where an owner hold may stand', () => {
  const hold = { by: 'rounds', ask: ASK, since: NOW, words: 'stopped' } as const;

  it('should be refused on a task at a phase, and allowed on a stalled, parked or ended one', () => {
    const at = (stage: WorkBlock['stage']) =>
      WorkBlockSchema.safeParse({ kind: 'make', stage, ownerHold: hold }).success;

    should(at('work')).be.false();
    should(at('built')).be.false();
    should(at('stalled')).be.true();
    should(at('parked')).be.true();
    should(at('dropped')).be.true();
    should(at('failed')).be.true();
  });
});
