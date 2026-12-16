import { describe, it } from 'bun:test';
import should from 'should';
import {
  type CardStage,
  type Task,
  type TriageRecord,
  type WorkBlock,
  type WorkDiscoveryRecord,
} from '../../../contract/index.ts';
import {
  recordedDiscovery,
  stagedWork,
  triageChildOf,
  triagedWork,
  type TriageFacts,
} from '../../../daemon/lib/work/stage-rules.ts';
import { boardTask } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

const NOW = '2026-12-16T12:00:00.000Z';
const FREE: TriageFacts = { closedLane: false, hasChildren: false };

/** A partly clear record: discovery names one inquiry, and one assumption blocks. */
const partly = (overrides: Partial<TriageRecord> = {}): TriageRecord =>
  triage({
    clarity: clarity({ approachKnown: false, noBlockingUnknowns: false }),
    assumptions: [{ text: 'the queue is the cause', blocking: true }],
    discovery: ['investigation'],
    ...overrides,
  });

/** A task already triaged by `record`, standing at `stage`. */
const triaged = (record: TriageRecord, stage: CardStage, work: Partial<WorkBlock> = {}): Task => {
  const decided = triagedWork(boardTask(), record, FREE);
  if (!decided.ok) throw new Error(decided.error.message);
  return boardTask({ work: { ...decided.value.work, stage, ...work } });
};

const staged = (task: Task, stage: CardStage, extra: { discovery?: WorkDiscoveryRecord; reason?: string } = {}) =>
  stagedWork(task, { stage, ...extra }, NOW);

describe('triagedWork', () => {
  it('should give a task with no work block its first one: kind, stage triage, the record and the tracked list', () => {
    // Arrange
    const record = partly();

    // Act
    const result = triagedWork(boardTask(), record, FREE);

    // Assert
    should(result.ok).equal(true);
    if (!result.ok) return;
    should(result.value.route).equal('discovery');
    should(result.value.work).deepEqual({
      kind: 'make',
      stage: 'triage',
      triage: record,
      discovery: { outcome: null, assumptions: [{ text: 'the queue is the cause', blocking: true, status: 'open' }] },
    });
  });

  it('should mark an emergency on the block and route it to mitigate-first whatever the clarity', () => {
    // Arrange / Act
    const result = triagedWork(boardTask(), partly({ emergency: true }), FREE);

    // Assert
    should(result.ok && result.value.route).equal('mitigate-first');
    should(result.ok && result.value.work.emergency).equal(true);
  });

  it('should keep what is not triage: priority, deadline and the topic stay when a task is triaged again', () => {
    // Arrange
    const topic = { ferret: 'lead', id: 'A7' };
    const task = workTask({ stage: 'triage', priority: 'high', deadline: '2026-12-20T00:00:00.000Z', topic });

    // Act
    const result = triagedWork(task, triage({ kind: 'act' }), FREE);

    // Assert
    should(result.ok && result.value.work).containEql({
      kind: 'act',
      stage: 'triage',
      priority: 'high',
      deadline: '2026-12-20T00:00:00.000Z',
      topic,
    });
  });

  it('should drop the facts of an older triage: its emergency, its discovery and its resume stage', () => {
    // Arrange
    const task = workTask({
      stage: 'triage',
      emergency: true,
      resumeTo: 'spec',
      discovery: { outcome: { outcome: 'clear' }, assumptions: [] },
    });

    // Act
    const result = triagedWork(task, triage(), FREE);

    // Assert
    should(result.ok && result.value.work.emergency).equal(undefined);
    should(result.ok && result.value.work.resumeTo).equal(undefined);
    should(result.ok && result.value.work.discovery).deepEqual({ outcome: null, assumptions: [] });
  });

  it('should refuse a task that is not a feature: a bug, infra or chore keeps its lanes', () => {
    // Arrange
    const bug = boardTask({ id: 'B1', kind: 'bug' });

    // Act
    const result = triagedWork(bug, triage(), FREE);

    // Assert
    should(result.ok).equal(false);
    should(!result.ok && result.error.message).containEql('only an F task');
  });

  it('should refuse a dropped task and a task in a closed lane: a finished task is not triaged', () => {
    // Arrange
    const dropped = boardTask({ dropped: { reason: 'no', at: NOW } as never });

    // Act
    const one = triagedWork(dropped, triage(), FREE);
    const two = triagedWork(boardTask(), triage(), { ...FREE, closedLane: true });

    // Assert
    should(one.ok).equal(false);
    should(two.ok).equal(false);
  });

  it('should refuse a task past triage: a change of mind is a new spec version', () => {
    // Arrange
    const task = triaged(triage(), 'spec');

    // Act
    const result = triagedWork(task, triage(), FREE);

    // Assert
    should(!result.ok && result.error.message).containEql('is at spec');
  });

  it('should refuse a second triage once the first made work under the task', () => {
    // Arrange
    const task = triaged(triage(), 'triage');

    // Act
    const again = triagedWork(task, triage(), { ...FREE, hasChildren: true });
    const first = triagedWork(boardTask(), triage(), { ...FREE, hasChildren: true });

    // Assert
    should(again.ok).equal(false);
    // A task never triaged may already have children: they are not triage's.
    should(first.ok).equal(true);
  });

  it('should refuse more assumptions than a task tracks, with the sentence the tracker gives', () => {
    // Arrange: parsed triage holds at most 48, so hand over an unparsed record that is over the stored list
    const many = Array.from({ length: 65 }, (_, index) => ({ text: `a${String(index)}`, blocking: false }));

    // Act
    const result = triagedWork(boardTask(), { ...triage(), assumptions: many }, FREE);

    // Assert
    should(!result.ok && result.error.message).containEql('at most 64 assumptions');
  });
});

describe('stagedWork: the moves go through part A', () => {
  it('should move a clear task triage → spec and record the stage and the lane facts it keeps', () => {
    // Arrange
    const task = triaged(triage(), 'triage');

    // Act
    const result = staged(task, 'spec', { reason: 'clear' });

    // Assert
    should(result.ok && result.value).containEql({ from: 'triage', to: 'spec', reason: 'clear' });
    should(result.ok && result.value.work.stage).equal('spec');
  });

  it('should refuse spec while triage asked for discovery (discovery-required), and allow discovery', () => {
    // Arrange
    const task = triaged(partly(), 'triage');

    // Act
    const refused = staged(task, 'spec');
    const allowed = staged(task, 'discovery');

    // Assert
    should(!refused.ok && refused.error.message).containEql('discovery-required');
    should(allowed.ok && allowed.value.to).equal('discovery');
  });

  it('should refuse a task with no triage: no work block, or a block with no record', () => {
    // Arrange / Act
    const legacy = staged(boardTask(), 'spec');
    const bare = staged(workTask({ stage: 'triage' }), 'spec');

    // Assert
    should(!legacy.ok && legacy.error.message).containEql('has not been triaged');
    should(!bare.ok && bare.error.message).containEql('no triage record');
  });

  it('should refuse the stages that have their own owner: failed, superseded, dropped', () => {
    // Arrange
    const task = triaged(triage(), 'triage');

    // Act
    const results = (['failed', 'superseded', 'dropped'] as const).map(stage => staged(task, stage));

    // Assert
    should(results.map(result => result.ok)).deepEqual([false, false, false]);
    should(!results[0]!.ok && results[0]!.error.message).containEql('only by the scheduler');
    should(!results[1]!.ok && results[1]!.error.message).containEql('new spec version');
    should(!results[2]!.ok && results[2]!.error.message).containEql('fy task drop');
  });

  it('should refuse a stage the task is already at, and a move the table does not have', () => {
    // Arrange
    const task = triaged(triage(), 'triage');

    // Act
    const same = staged(task, 'triage');
    const jump = staged(task, 'done');

    // Assert
    should(!same.ok && same.error.message).containEql('already at triage');
    should(!jump.ok && jump.error.message).containEql('no-such-move');
  });

  it('should keep a discovery that has not cleared from the spec: no outcome, no forward move (A3)', () => {
    // Arrange: the stored list is triage's, still open
    const task = triaged(partly(), 'discovery');

    // Act
    const result = staged(task, 'spec');

    // Assert
    should(!result.ok && result.error.message).containEql('discovery-open');
  });

  it('should let discovery end clear in one record and then move on (the full tracked list is what the rule reads)', () => {
    // Arrange
    const task = triaged(partly(), 'discovery');
    const record: WorkDiscoveryRecord = {
      outcome: { outcome: 'clear' },
      settle: ['the queue is the cause'],
      add: [],
    };

    // Act
    const recorded = staged(task, 'discovery', { discovery: record });
    const moved =
      recorded.ok && staged({ ...task, work: recorded.value.work }, 'spec', { reason: 'discovery found the cause' });

    // Assert
    should(recorded.ok && recorded.value.to).equal('discovery');
    should(moved && moved.ok && moved.value.work.stage).equal('spec');
  });

  it('should NOT clear on settled-only-the-new ones: an assumption triage raised that is still open holds the spec back (A2)', () => {
    // Arrange: triage raised one blocking assumption; discovery adds and settles a different one
    const task = triaged(partly(), 'discovery');
    const record: WorkDiscoveryRecord = {
      outcome: { outcome: 'clear' },
      settle: ['the new one'],
      add: [{ text: 'the new one', blocking: true }],
    };

    // Act
    const result = staged(task, 'discovery', { discovery: record });

    // Assert: the clear is refused because the FIRST (triage's) blocking assumption is still open
    should(!result.ok && result.error.message).containEql('no blocking assumption left open');
  });

  it('should keep a fanned-out discovery where it is, and then let it end clear (D8)', () => {
    // Arrange
    const task = triaged(partly(), 'discovery');
    const fanned: WorkDiscoveryRecord = {
      outcome: { outcome: 'fanned-out', children: ['F2', 'F3'] },
      settle: [],
      add: [],
    };

    // Act
    const stays = staged(task, 'discovery', { discovery: fanned });
    const refused = stays.ok && staged({ ...task, work: stays.value.work }, 'spec');
    const cleared =
      stays.ok &&
      staged({ ...task, work: stays.value.work }, 'discovery', {
        discovery: { outcome: { outcome: 'clear' }, settle: ['the queue is the cause'], add: [] },
      });

    // Assert
    should(stays.ok && stays.value.work.stage).equal('discovery');
    should(stays.ok && stays.value.work.discovery?.outcome).deepEqual(fanned.outcome);
    should(refused && !refused.ok).equal(true);
    should(cleared && cleared.ok && cleared.value.work.discovery?.outcome).deepEqual({ outcome: 'clear' });
  });

  it('should refuse a discovery record at any other stage', () => {
    // Arrange
    const task = triaged(triage(), 'spec');

    // Act
    const result = staged(task, 'work', {
      discovery: { outcome: { outcome: 'clear' }, settle: [], add: [] },
    });

    // Assert
    should(!result.ok && result.error.message).containEql('discovery is recorded while a task stands in discovery');
  });

  it('should park from a phase remembering where it was, and resume only there', () => {
    // Arrange
    const task = triaged(triage(), 'spec');

    // Act
    const parked = staged(task, 'parked', { reason: 'later' });
    const back = parked.ok ? staged({ ...task, work: parked.value.work }, 'spec') : parked;
    const wrong = parked.ok ? staged({ ...task, work: parked.value.work }, 'work') : parked;

    // Assert
    should(parked.ok && parked.value.work.resumeTo).equal('spec');
    should(back.ok && back.value.work.resumeTo).equal(undefined);
    should(!wrong.ok && wrong.error.message).containEql('resume-target-mismatch');
  });

  it('should keep the resume stage when a stalled task is parked, and drop it when a failed one is', () => {
    // Arrange
    const stalled = triaged(triage(), 'stalled', { resumeTo: 'work' });
    const failed = triaged(triage(), 'failed');

    // Act
    const one = staged(stalled, 'parked');
    const two = staged(failed, 'parked');

    // Assert
    should(one.ok && one.value.work.resumeTo).equal('work');
    should(two.ok && two.value.work.resumeTo).equal(undefined);
  });

  it('should record the built milestone on entering built, keep it through parking, and end a live proof on leaving', () => {
    // Arrange
    const working = triaged(triage(), 'work');
    const proof = { via: 'watch' as const, since: NOW };

    // Act
    const built = staged(working, 'built');
    const builtTask = built.ok ? { ...working, work: { ...built.value.work, proof } } : working;
    const parked = staged(builtTask, 'parked');
    const done = staged(builtTask, 'done');

    // Assert
    should(built.ok && built.value.work.milestones).deepEqual({ builtAt: NOW });
    should(parked.ok && parked.value.work.milestones).deepEqual({ builtAt: NOW });
    should(parked.ok && parked.value.work.proof).equal(undefined);
    should(done.ok && done.value.work.proof).equal(undefined);
  });

  it('should not let a make task skip its build, and finish a built one (done is isDone)', () => {
    // Arrange
    const working = triaged(triage(), 'work');
    const built = triaged(triage(), 'built', { milestones: { builtAt: NOW } });

    // Act
    const skip = staged(working, 'done');
    const finish = staged(built, 'done');

    // Assert
    should(!skip.ok && skip.error.message).containEql('proof-required');
    should(finish.ok && finish.value.work.stage).equal('done');
  });

  it('should refuse done for a built make task that records no build (isDone reads the milestones)', () => {
    // Arrange: a block that says built but never recorded when
    const task = triaged(triage(), 'built');

    // Act
    const result = staged(task, 'done');

    // Assert
    should(!result.ok && result.error.message).containEql('is done after it is built');
  });

  it('should move a task of another kind work → done without a build', () => {
    // Arrange
    const task = triaged(triage({ kind: 'act' }), 'work');

    // Act
    const result = staged(task, 'done');

    // Assert
    should(result.ok && result.value.work.stage).equal('done');
    should(staged(task, 'built').ok).equal(false);
  });

  it('should refuse any move from a finished task', () => {
    // Arrange
    const done = triaged(triage(), 'done');

    // Act
    const result = staged(done, 'parked');

    // Assert
    should(!result.ok && result.error.message).containEql('terminal');
  });
});

describe('recordedDiscovery', () => {
  const start = { outcome: null, assumptions: [{ text: 'a', blocking: true, status: 'open' as const }] };

  it('should refuse to settle an assumption nobody raised, naming the text it wanted', () => {
    // Act
    const result = recordedDiscovery(start, { settle: ['b'], add: [] });

    // Assert
    should(!result.ok && result.error.message).containEql('no assumption says "b"');
  });

  it('should settle an assumption added in the same record', () => {
    // Act
    const result = recordedDiscovery(start, { settle: ['b'], add: [{ text: 'b', blocking: false }] });

    // Assert
    should(result.ok && result.value.assumptions.map(each => each.status)).deepEqual(['open', 'settled']);
  });

  it('should refuse more assumptions than a task tracks', () => {
    // Arrange
    const add = Array.from({ length: 64 }, (_, index) => ({ text: `n${String(index)}`, blocking: false }));

    // Act
    const result = recordedDiscovery(start, { settle: [], add });

    // Assert
    should(!result.ok && result.error.message).containEql('at most 64 assumptions');
  });

  it('should let an inconclusive discovery end with a blocking assumption still open', () => {
    // Act
    const result = recordedDiscovery(start, {
      outcome: { outcome: 'inconclusive', learned: 'the logs rotate daily', options: ['widen-bound', 'park'] },
      settle: [],
      add: [],
    });

    // Assert
    should(result.ok && result.value.outcome?.outcome).equal('inconclusive');
  });
});

describe('triageChildOf', () => {
  const task = { title: 'Fix the login page for everyone today please', ask: { text: 'x', source: 'owner' } };

  it('should make an emergency mitigation of at most five words, marked emergency', () => {
    // Act
    const child = triageChildOf(task, 'mitigate-first');

    // Assert
    should(child).containEql({ purpose: 'mitigate', kind: 'act', emergency: true });
    should(child?.title.split(/\s+/u).length).be.belowOrEqual(5);
    should(child?.title.startsWith('Mitigate: ')).equal(true);
  });

  it('should make a scoping find-out for a vague task, and nothing for the spec and discovery routes', () => {
    // Act / Assert
    should(triageChildOf(task, 'scoping-with-owner')).containEql({
      purpose: 'scope',
      kind: 'find-out',
      emergency: false,
    });
    should(triageChildOf(task, 'scoping-with-owner')?.brief).containEql('Inquiry: scoping');
    should(triageChildOf(task, 'spec')).equal(null);
    should(triageChildOf(task, 'discovery')).equal(null);
  });
});
