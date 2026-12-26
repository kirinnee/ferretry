import { describe, it } from 'bun:test';
import should from 'should';
import {
  type CardStage,
  type Task,
  type TriageRecord,
  type WorkBlock,
  type WorkDiscoveryRecord,
} from '../../../contract/index.ts';
import type { Waiting } from '../../../daemon/lib/work/dependencies.ts';
import { type Holds, NO_HOLDS } from '../../../daemon/lib/work/holds.ts';
import {
  childTitle,
  recordedDiscovery,
  stagedWork,
  triageChildOf,
  triagedWork,
  type TriageFacts,
} from '../../../daemon/lib/work/stage-rules.ts';
import { boardTask } from '../../support/board.ts';
import { APPROVED_SPEC, workTask } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

const NOW = '2026-12-16T12:00:00.000Z';
const FREE: TriageFacts = { hasChildren: false };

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
  return boardTask({
    work: { ...decided.value.work, stage, ...(stage === 'spec' ? { spec: APPROVED_SPEC } : {}), ...work },
  });
};

const staged = (
  task: Task,
  stage: CardStage,
  extra: { discovery?: WorkDiscoveryRecord; reason?: string } = {},
  waiting: readonly Waiting[] = [],
  holds: Holds = NO_HOLDS,
) => stagedWork(task, { stage, ...extra }, NOW, waiting, holds);

const waitingOn = (id: string): Waiting => ({ ref: { id } });
const holding = (holds: Partial<Holds>): Holds => ({ ...NO_HOLDS, ...holds });
const refs = (...ids: string[]) => ids.map(id => ({ id }));

describe("a task made for an agenda of a topic (E3' declared gap)", () => {
  const topic = { ferret: 'lead', id: 'A12' };
  it('should put the first Work block of a top task on the topic its agenda was on, and leave a topic it already has', () => {
    const made = triagedWork(boardTask({ topic }), partly(), FREE);
    should(made.ok && made.value.work.topic).deepEqual(topic);
    const kept = triagedWork(
      boardTask({ topic, work: { kind: 'make', stage: 'triage', topic: { ferret: 'board', id: 'A99' } } }),
      partly(),
      FREE,
    );
    should(kept.ok && kept.value.work.topic).deepEqual({ ferret: 'board', id: 'A99' });
  });

  it('should leave a child without it (a child reads its top task’s topic) and a task with none without one', () => {
    const child = triagedWork(boardTask({ topic, parent: { id: 'F9' } }), partly(), FREE);
    should(child.ok && child.value.work.topic).equal(undefined);
    const plain = triagedWork(boardTask(), partly(), FREE);
    should(plain.ok && plain.value.work.topic).equal(undefined);
  });
});

describe('triagedWork', () => {
  it('should refuse a dropped task: a finished task is not triaged', () => {
    // Arrange
    const dropped = boardTask({ dropped: { reason: 'superseded', at: NOW } });

    // Act
    const result = triagedWork(dropped, partly(), FREE);

    // Assert
    should(result.ok).equal(false);
    if (result.ok) return;
    should(result.error.message).match(/is dropped: a finished task is not triaged/u);
  });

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

  it('should keep the emergency of a task made to mitigate one, whatever the record says, and route it by clarity alone', () => {
    // Arrange
    const child = workTask({
      kind: 'act',
      stage: 'triage',
      emergency: true,
      priority: 'urgent',
      origin: { kind: 'mitigation', of: 'F1' },
    });

    // Act
    const asEmergency = triagedWork(child, triage({ kind: 'act', emergency: true }), FREE);
    const plain = triagedWork(child, triage({ kind: 'act' }), FREE);
    const vague = triagedWork(
      child,
      triage({
        kind: 'act',
        clarity: clarity({ doneCheckable: false, noBlockingUnknowns: false }, true),
        assumptions: [{ text: 'the goal is unclear', blocking: true }],
        discovery: ['scoping'],
      }),
      FREE,
    );

    // Assert
    for (const result of [asEmergency, plain]) {
      should(result.ok && result.value.route).equal('spec');
      should(result.ok && result.value.work).containEql({
        emergency: true,
        priority: 'urgent',
        origin: { kind: 'mitigation', of: 'F1' },
      });
    }
    should(vague.ok && vague.value.route).equal('scoping-with-owner');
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

  it('should keep a fanned-out discovery where it is, hold it while a child is open, and then let it end clear (D8)', () => {
    // Arrange
    const task = triaged(partly(), 'discovery');
    const fanned: WorkDiscoveryRecord = {
      outcome: { outcome: 'fanned-out', children: ['F2', 'F3'] },
      settle: [],
      add: [],
    };
    const clear: WorkDiscoveryRecord = { outcome: { outcome: 'clear' }, settle: ['the queue is the cause'], add: [] };
    const inconclusive: WorkDiscoveryRecord = {
      outcome: { outcome: 'inconclusive', learned: 'not yet', options: ['park'] },
      settle: [],
      add: [],
    };

    // Act
    const stays = staged(task, 'discovery', { discovery: fanned });
    const fannedTask = { ...task, work: stays.ok ? stays.value.work : task.work };
    const refused = staged(fannedTask, 'spec');
    // The hold is the stored fan-out's own unfinished children, whatever the dependency edges say (an edge deleted, a child built)
    const heldClear = staged(fannedTask, 'discovery', { discovery: clear }, [], holding({ fanned: refs('F3') }));
    const heldInconclusive = staged(
      fannedTask,
      'discovery',
      { discovery: inconclusive },
      [],
      holding({ fanned: refs('F2', 'F3') }),
    );
    const unrelated = staged(fannedTask, 'discovery', { discovery: clear }, [waitingOn('F9')]);
    const cleared = staged(fannedTask, 'discovery', { discovery: clear });

    // Assert
    should(stays.ok && stays.value.work.stage).equal('discovery');
    should(stays.ok && stays.value.work.discovery?.outcome).deepEqual(fanned.outcome);
    should(!refused.ok).equal(true);
    should(!heldClear.ok && heldClear.error.code).equal('blocked-by');
    should(!heldClear.ok && heldClear.error.message).containEql('&F3');
    should(!heldInconclusive.ok && heldInconclusive.error.message).containEql('&F2, &F3');
    should(unrelated.ok).equal(true);
    should(cleared.ok && cleared.value.work.discovery?.outcome).deepEqual({ outcome: 'clear' });
  });

  it('should keep every child a second fan-out names beside the first ones, so no wait is forgotten', () => {
    // Arrange
    const task = triaged(partly(), 'discovery');
    const fan = (children: string[]): WorkDiscoveryRecord => ({
      outcome: { outcome: 'fanned-out', children },
      settle: [],
      add: [],
    });

    // Act
    const first = staged(task, 'discovery', { discovery: fan(['F2', 'F3']) });
    const second = staged({ ...task, work: first.ok ? first.value.work : task.work }, 'discovery', {
      discovery: fan(['F3', 'F4']),
    });

    // Assert
    should(second.ok && second.value.work.discovery?.outcome).deepEqual({
      outcome: 'fanned-out',
      children: ['F2', 'F3', 'F4'],
    });
  });

  it('should not let an emergency leave triage for discovery or the spec while its mitigation is open', () => {
    // Arrange
    const clear = triaged(triage({ emergency: true }), 'triage');
    const some = triaged(partly({ emergency: true }), 'triage');
    const held = holding({ mitigation: refs('F2') });

    // Act: the hold is the mitigation child's stored origin, so it holds with NO dependency edge at all
    const spec = staged(clear, 'spec', {}, [], held);
    const discovery = staged(some, 'discovery', {}, [], held);
    const parked = staged(clear, 'parked', {}, [], held);
    const done = staged(clear, 'spec', {}, [waitingOn('F2')]);

    // Assert
    should(!spec.ok && spec.error.code).equal('blocked-by');
    should(!spec.ok && spec.error.message).containEql('mitigation &F2');
    should(!discovery.ok && discovery.error.message).containEql('mitigation &F2');
    should(parked.ok).equal(true);
    should(done.ok).equal(true);
    should(staged(clear, 'spec').ok).equal(true);
  });

  it('should not let a vague task reach spec, or clear its discovery, while its scoping child is open (G5)', () => {
    // Arrange: a vague task in discovery with a blocking unknown
    const task = triaged(
      triage({
        clarity: clarity({ doneCheckable: false, noBlockingUnknowns: false }, true),
        assumptions: [{ text: 'Goal is unknown', blocking: true }],
        discovery: ['scoping'],
      }),
      'discovery',
    );
    const clear: WorkDiscoveryRecord = { outcome: { outcome: 'clear' }, settle: ['Goal is unknown'], add: [] };
    const open = holding({ scoping: refs('F2') });

    // Act
    const cleared = staged(task, 'discovery', { discovery: clear }, [], open);
    const spec = staged(task, 'spec', { discovery: clear }, [], open);
    const after = staged(task, 'spec', { discovery: clear });
    // the discovery was already recorded clear: the move to spec is still held by the scoping
    const recordedClear = staged(task, 'discovery', { discovery: clear });
    const onRecord = { ...task, work: recordedClear.ok ? recordedClear.value.work : task.work } as Task;
    const stillHeld = staged(onRecord, 'spec', {}, [], open);
    const released = staged(onRecord, 'spec');

    // Assert
    should(!cleared.ok && cleared.error.code).equal('blocked-by');
    should(!cleared.ok && cleared.error.message).containEql('scoping &F2');
    should(!spec.ok && spec.error.code).equal('blocked-by');
    should(after.ok).equal(true);
    should(!stillHeld.ok && stillHeld.error.code).equal('blocked-by');
    should(!stillHeld.ok && stillHeld.error.message).containEql('reach spec until its scoping &F2');
    should(released.ok).equal(true);
  });

  it('should keep the kind a route gave a task through its own triage, whatever the record says (G4)', () => {
    // Arrange
    const mitigation = workTask({ kind: 'act', stage: 'triage', origin: { kind: 'mitigation', of: 'F1' } });
    const scoping = workTask({ kind: 'find-out', stage: 'triage', origin: { kind: 'scoping', of: 'F1' } });

    // Act
    const act = triagedWork(mitigation, triage({ kind: 'make' }), FREE);
    const findOut = triagedWork(scoping, triage({ kind: 'make' }), FREE);
    const own = triagedWork(boardTask(), triage({ kind: 'make' }), FREE);

    // Assert
    should(act.ok && [act.value.work.kind, act.value.work.triage?.kind]).deepEqual(['act', 'act']);
    should(findOut.ok && [findOut.value.work.kind, findOut.value.work.triage?.kind]).deepEqual([
      'find-out',
      'find-out',
    ]);
    should(own.ok && own.value.work.kind).equal('make');
  });

  it('should refuse a tracked entry that disagrees with triage about whether it blocks, in either direction (G6)', () => {
    // Arrange
    const mark = (blocking: boolean, raised: boolean): Task =>
      triaged(triage({ assumptions: [{ text: 'a', blocking: raised }], discovery: ['investigation'] }), 'discovery', {
        discovery: { outcome: null, assumptions: [{ text: 'a', blocking, status: 'open' }] },
      });

    // Act
    const hidden = staged(mark(false, true), 'parked');
    const invented = staged(mark(true, false), 'parked');
    const agreed = staged(mark(true, true), 'parked');

    // Assert
    should(!hidden.ok && hidden.error.message).containEql(
      'tracks "a" as not blocking but triage raised it as blocking',
    );
    should(!invented.ok && invented.error.message).containEql('tracks "a" as blocking but triage raised it as not');
    should(agreed.ok).equal(true);
  });

  it('should refuse a triage that raises one assumption text twice, with a sentence (O2)', () => {
    // Arrange
    const twice = partly({
      assumptions: [
        { text: 'the queue is the cause', blocking: true },
        { text: 'the queue is the cause', blocking: false },
      ],
    });

    // Act
    const refused = triagedWork(boardTask(), twice, FREE);

    // Assert
    should(!refused.ok && refused.error.message).containEql('"the queue is the cause" is raised twice');
  });

  it('should read the tracked list per TEXT, so a stored list holding one text twice still moves and one blocking entry blocks (O2)', () => {
    // Arrange: stored before a text had to be unique: the same text raised blocking and not blocking
    const raised = partly({
      assumptions: [
        { text: 'the queue is the cause', blocking: true },
        { text: 'the queue is the cause', blocking: false },
      ],
    });
    const twin = (first: boolean, second: boolean): Task =>
      boardTask({
        work: {
          kind: 'make',
          stage: 'triage',
          triage: raised,
          discovery: {
            outcome: null,
            assumptions: [
              { text: 'the queue is the cause', blocking: first, status: 'open' },
              { text: 'the queue is the cause', blocking: second, status: 'open' },
            ],
          },
        },
      });

    // Act
    const moves = staged(twin(true, false), 'discovery');
    const reversed = staged(twin(false, true), 'discovery');
    const hidden = staged(twin(false, false), 'discovery');

    // Assert
    should(moves.ok && moves.value.to).equal('discovery');
    should(reversed.ok).equal(true);
    should(!hidden.ok && hidden.error.message).containEql('tracks "the queue is the cause" as not blocking');
  });

  it('should refuse to start the work, or leave it, while a dependency is open, with the one rule for every stage move', () => {
    // Arrange
    const spec = triaged(triage(), 'spec');
    const built = triaged(triage(), 'work');

    // Act
    const work = staged(spec, 'work', {}, [waitingOn('F2'), waitingOn('F4')]);
    const done = staged(built, 'built', {}, [waitingOn('F2')]);

    // Assert
    should(!work.ok && work.error.code).equal('blocked-by');
    should(!work.ok && work.error.message).containEql('&F2, &F4');
    should(!done.ok && done.error.message).containEql('cannot start built');
  });

  it("should start tracking triage's assumptions when the block holds none, and never drop a stored one on a move", () => {
    // Arrange: a block with no discovery facts (a task stored before they were written)
    const record = partly();
    const bare = boardTask({ work: { kind: 'make', stage: 'discovery', triage: record } });
    const kept = boardTask({
      work: {
        kind: 'make',
        stage: 'triage',
        triage: partly(),
        discovery: {
          outcome: null,
          assumptions: [
            { text: 'the queue is the cause', blocking: true, status: 'open' },
            { text: 'found later', blocking: false, status: 'open' },
          ],
        },
      },
    });

    // Act
    const clearEmpty = staged(bare, 'discovery', {
      discovery: { outcome: { outcome: 'clear' }, settle: [], add: [] },
    });
    const settled = staged(bare, 'discovery', {
      discovery: { outcome: { outcome: 'clear' }, settle: ['the queue is the cause'], add: [] },
    });
    const parked = staged(kept, 'parked');

    // Assert
    should(!clearEmpty.ok && clearEmpty.error.message).containEql('no blocking assumption left open');
    should(settled.ok && settled.value.work.discovery?.assumptions).deepEqual([
      { text: 'the queue is the cause', blocking: true, status: 'settled' },
    ]);
    should(parked.ok && parked.value.work.discovery?.assumptions.map(each => each.text)).deepEqual([
      'the queue is the cause',
      'found later',
    ]);
  });

  it('should refuse a move on a tracked list that lacks an assumption triage raised, and a list too long to start', () => {
    // Arrange
    const short = boardTask({
      work: {
        kind: 'make',
        stage: 'discovery',
        triage: partly(),
        discovery: { outcome: null, assumptions: [] },
      },
    });
    const huge = boardTask({
      work: {
        kind: 'make',
        stage: 'discovery',
        triage: {
          ...partly(),
          assumptions: Array.from({ length: 65 }, (_, at) => ({ text: `a${at}`, blocking: false })),
        },
      },
    });

    // Act
    const lacking = staged(short, 'discovery', { discovery: { outcome: { outcome: 'clear' }, settle: [], add: [] } });
    const long = staged(huge, 'parked');

    // Assert
    should(!lacking.ok && lacking.error.message).containEql('triage raised "the queue is the cause"');
    should(!long.ok && long.error.message).containEql('at most 64 assumptions');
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
  const task = { id: 'F1', title: 'Fix the login page for everyone today please' } as const;

  it('should make an emergency mitigation of at most five words, marked emergency', () => {
    // Act
    const child = triageChildOf(task, 'mitigate-first');

    // Assert
    should(child).containEql({ purpose: 'mitigate', kind: 'act', emergency: true });
    should(child?.title.split(/\s+/u).length).be.belowOrEqual(5);
    should(child?.title.startsWith('Mitigate: ')).equal(true);
    should(child?.origin).deepEqual({ kind: 'mitigation', of: 'F1' });
    should(child?.brief).containEql('Fix the login page for everyone today please');
  });

  it('should fit a generated title to the title schema: five words, 200 characters, cut at a word boundary', () => {
    // Arrange
    const oneWord = 'x'.repeat(200);
    const twoLong = `${'a'.repeat(100)} ${'b'.repeat(100)}`;

    // Act
    const single = childTitle('Mitigate:', oneWord);
    const cut = childTitle('Scope:', twoLong);
    const short = childTitle('Scope:', '  make   it nicer  ');
    const wide = childTitle('Scope:', 'a b c d e f g');
    const astral = childTitle('Scope:', '😀'.repeat(150));

    // Assert
    should(single.length).be.belowOrEqual(200);
    should(single).equal(`Mitigate: ${'x'.repeat(190)}`);
    should(cut).equal(`Scope: ${'a'.repeat(100)}`);
    should(short).equal('Scope: make it nicer');
    should(wide).equal('Scope: a b c d');
    should(astral.length).be.belowOrEqual(200);
    should(astral.isWellFormed()).equal(true);
    should(triageChildOf({ id: 'F1', title: oneWord }, 'mitigate-first')?.title.length).be.belowOrEqual(200);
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

describe('stagedWork: the yes is the gate out of spec (E3p)', () => {
  it('should refuse to leave spec for work or plans without an approved spec, and say what to do', () => {
    // Arrange
    const unapproved = triaged(triage(), 'spec', { spec: undefined });
    const waiting = triaged(triage(), 'spec', { spec: { version: 1, bytes: 0 } });

    // Act
    const none = staged(unapproved, 'work');
    const summary = staged(waiting, 'work');

    // Assert
    should(!none.ok && none.error.code).equal('blocked-by');
    should(!none.ok && none.error.message).containEql('fy task approve');
    should(!summary.ok && summary.error.message).containEql('no approved spec');
  });

  it('should leave spec once the spec holds a yes, and go to plans when its text splits', () => {
    // Arrange
    const approved = triaged(triage(), 'spec');
    const splitting = triaged(triage(), 'spec', {
      spec: { ...APPROVED_SPEC, markdown: '## Plans\n\n- a\n- b\n', bytes: 17 },
    });

    // Act
    const work = staged(approved, 'work');
    const wrong = staged(splitting, 'work');
    const plans = staged(splitting, 'plans');

    // Assert
    should(work.ok && work.value.to).equal('work');
    should(!wrong.ok && wrong.error.message).containEql('plans-required');
    should(plans.ok && plans.value.to).equal('plans');
  });

  it('should read a proof check from the stored spec text: a built make task then goes to proven', () => {
    // Arrange
    const proving = triaged(triage(), 'built', {
      spec: { ...APPROVED_SPEC, markdown: '## Proven check\n\nrun the chaos suite\n', bytes: 38 },
    });
    const plain = triaged(triage(), 'built', { spec: APPROVED_SPEC });

    // Act
    const direct = staged(proving, 'done');
    const proven = staged(proving, 'proven');
    const none = staged(plain, 'proven');

    // Assert
    should(!direct.ok && direct.error.message).containEql('proof-required');
    should(proven.ok && proven.value.to).equal('proven');
    should(!none.ok && none.error.message).containEql('no-proof-check');
  });
});

describe('a tiny task that turns out to need a plan', () => {
  const tiny = (work: Partial<WorkBlock> = {}) =>
    workTask({ stage: 'work', triage: triage({ size: 'tiny', quick: true }), doneSignalledAt: NOW, ...work });

  it('should go back to spec with a reason, and is no quick task any more', () => {
    const back = staged(tiny(), 'spec', { reason: 'it needs a choice of the owner' });

    if (!back.ok) throw new Error(back.error.message);
    should(back.value).containEql({ from: 'work', to: 'spec', reason: 'it needs a choice of the owner' });
    should(back.value.work.stage).equal('spec');
    should(back.value.work.triage).eql(triage({ size: 'tiny' }));
    should(back.value.work.doneSignalledAt).be.undefined();
  });

  it('should ask for the reason, with the command to run', () => {
    const silent = staged(tiny(), 'spec');

    should(!silent.ok && silent.error.message).containEql('spec --reason');
  });

  it('should refuse a task with an approved plan as before', () => {
    const planned = staged(workTask({ stage: 'work', triage: triage(), spec: APPROVED_SPEC }), 'spec', { reason: 'x' });

    should(!planned.ok && planned.error.message).containEql('no-such-move');
  });
});
