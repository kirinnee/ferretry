import { describe, it } from 'bun:test';
import should from 'should';
import {
  type Task,
  type TaskId,
  type TaskView,
  type WorkBlock,
  workLaneOf,
  workLaneOfTask,
  workSpecOf,
} from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/graph.ts';
import { deriveActivities } from '../../../daemon/lib/board/index.ts';
import { rosterOf } from '../board/support.ts';
import { RoundOutcomeService } from '../../../daemon/lib/work/round-outcome-service.ts';
import { RoundRuns } from '../../../daemon/lib/work/round-runs.ts';
import { workViewFacts } from '../../../daemon/lib/work/view-facts.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const approved = workSpecOf({
  version: 1,
  markdown: '## Goal\n\nit is said\n',
  approved: { via: 'owner', at: NOW, by: 'owner' },
});

/** F12, a make task at work that nobody is assigned to (the lead holds it only as owner). */
const atWork = (over: Partial<Task> = {}, work: Partial<WorkBlock> = {}): Task =>
  boardTask({
    id: 'F12',
    owner: 'lead',
    assignee: null,
    work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }), spec: approved, ...work },
    ...over,
  });

const lane = (world: ReturnType<typeof workWorld>): string =>
  (world.store.cards.get('F12' as TaskId) as Task).laneId as string;

describe('a task whose rounds run stands under Doing', () => {
  it('should read as doing at work with a run, with or without an assignee, and change nothing for any other stage', () => {
    should(workLaneOf('work', { working: false, proving: false })).equal('ready');
    should(workLaneOf('work', { working: false, proving: false, onRounds: true })).equal('doing');
    should(workLaneOf('work', { working: true, proving: false })).equal('doing');
    should(workLaneOf('built', { working: false, proving: false, onRounds: true })).equal('built');
    should(workLaneOf('stalled', { working: false, proving: false, onRounds: true })).equal('ready');
    should(workLaneOfTask({ work: atWork().work, assignee: null, onRounds: true })).equal('doing');
  });

  it('should keep the whole set Loops says and hand back only the tasks whose standing changed', () => {
    const runs = new RoundRuns();
    should([...runs.replace(['F1' as TaskId, 'F2' as TaskId])].sort()).eql(['F1', 'F2']);
    should(runs.has('F1' as TaskId)).be.true();
    should([...runs.replace(['F2' as TaskId, 'F3' as TaskId])].sort()).eql(['F1', 'F3']);
    should(runs.has('F1' as TaskId)).be.false();
    should(runs.replace([])).eql(['F2', 'F3']);
  });

  it('should put a task at work under Doing while its run lasts, and back to Ready when the run is gone', async () => {
    const world = workWorld([atWork()]);

    await world.rounds.running(['F12' as TaskId]);
    should(lane(world)).equal('doing');
    should(world.roundRuns.has('F12' as TaskId)).be.true();

    // a run that ended any way at all (a pass, a trip, a money stop, a drop, a restart) is simply no longer in the set
    await world.rounds.running(['F12' as TaskId]);
    await world.rounds.running([]);
    should(lane(world)).equal('ready');
    // A running loop is said at each look (its line is written once: `markLoop`), so a first write that failed is made up for. Its end is said once.
    should(world.marked).eql([
      { task: 'F12', runs: true },
      { task: 'F12', runs: true },
      { task: 'F12', runs: false },
    ]);
  });

  it('should look at every task at work with the first set after a start: a loop may have ended untold', async () => {
    const world = workWorld([atWork()]);
    await world.rounds.running([]);
    should(world.marked).eql([{ task: 'F12', runs: false }]);
    await world.rounds.running([]);
    should(world.marked).have.length(1);
  });

  it('should say that the loop has ended when it passed: the task stands at built by then', async () => {
    const world = workWorld([atWork()]);
    await world.rounds.running(['F12' as TaskId]);
    world.store.cards.set('F12' as TaskId, atWork({}, { stage: 'built' }));
    await world.rounds.running([]);
    should(world.marked.at(-1)).eql({ task: 'F12', runs: false });
    should(world.marked).have.length(2);
  });

  it('should leave a task that is not at work, and a task nobody ran, as it was', async () => {
    const world = workWorld([atWork({}, { stage: 'built' })]);
    await world.rounds.running(['F12' as TaskId]);
    should((world.store.cards.get('F12' as TaskId) as Task).work.stage).equal('built');
    should(lane(world)).not.equal('doing');
  });

  it('should not fail when the board refuses the lane change: it is looked at again next time', async () => {
    const world = workWorld([atWork()], { moving: async () => ({ allow: false as const, reason: 'held' }) });
    await world.rounds.running(['F12' as TaskId]);
    should(lane(world)).equal('ready');
  });

  it('should show the view under Doing for a task with a run, and not otherwise', () => {
    const task = atWork();
    const index = new BoardIndex([task], 'm');
    const base = {
      index,
      blockedBy: [] as TaskView['blockedBy'],
      dangling: false,
      openAsks: [] as TaskView['openAsks'],
    };
    should(workViewFacts(task, { ...base, onRounds: true }).lane).equal('doing');
    should(workViewFacts(task, base).lane).equal('ready');
  });

  describe('a restart of the Board with a run under way', () => {
    // The assignee is gone from the roster: told no run is on it, the Board would call it orphaned (as it does today).
    const abandoned = () => atWork({ assignee: 'ghost' });
    const read = (runs: RoundRuns) => {
      const task = abandoned();
      const inputs = { cards: [task], index: new BoardIndex([task], 'm'), asks: new Map(), rounds: runs };
      return deriveActivities(inputs, rosterOf([]), Date.parse(NOW)).get(task.id)?.activity;
    };

    it('should call nothing orphaned while it waits for Loops to say which runs there are, and judge again once it has said', () => {
      const runs = new RoundRuns(() => true);
      should(runs.settling()).be.true();
      should(read(runs)).equal('idle');

      runs.replace([]);
      should(runs.settling()).be.false();
      should(read(runs)).equal('orphaned');
    });

    it('should hold the task while its run is said: never orphaned, never stale', () => {
      const runs = new RoundRuns(() => true);
      runs.replace(['F12' as TaskId]);
      should(read(runs)).equal('active');
    });

    it('should hold no run once Loops is switched off while the daemon runs: nothing reads Doing by a stale set', () => {
      let on = true;
      const runs = new RoundRuns(() => on);
      runs.replace(['F12' as TaskId]);
      should(runs.has('F12' as TaskId)).be.true();
      on = false;
      should(runs.has('F12' as TaskId)).be.false();
    });

    it('should never wait when Loops is off: nothing is judged by guess either way', () => {
      should(new RoundRuns(() => false).settling()).be.false();
    });

    it('should write nothing of its own: no history line, no ask, no write before the first set is said', async () => {
      const world = workWorld([atWork()]);
      const before = world.store.writes.length;
      should(world.store.writes.length).equal(before);
      should(world.raised.approvals).eql([]);

      await world.rounds.running(['F12' as TaskId]);
      const stored = world.store.cards.get('F12' as TaskId) as Task;
      should(stored.history.length).equal(atWork().history.length);
      should(world.raised.approvals).eql([]);
    });
  });
});

describe('the set of runs, read where it can fail', () => {
  it('should do nothing at all without a set of runs (Loops is not in use): no read, no write', async () => {
    const service = new RoundOutcomeService({} as never, {} as never);
    await service.running(['F12' as TaskId]);
  });

  it('should write nothing for a task another write has moved to its lane since it was looked up', async () => {
    const world = workWorld([atWork()]);
    await world.rounds.running(['F12' as TaskId]);
    const moved = world.store.cards.get('F12' as TaskId) as Task;
    should(moved.laneId).equal('doing');

    // The list was read before that write: it still says Ready.
    world.store.workAt = async () => [{ ...moved, laneId: 'ready' } as Task];
    await world.rounds.running(['F12' as TaskId]);
    should(world.store.cards.get('F12' as TaskId)).equal(moved);
  });

  it('should let a failure that is no refusal of the board through, so the next look tries again', async () => {
    const world = workWorld([atWork()], {
      moving: async () => {
        throw new Error('the disk is gone');
      },
    });
    await world.rounds.running(['F12' as TaskId]).then(
      () => should.fail('expected the failure', 'nothing', 'it is thrown'),
      (error: unknown) => should(String(error)).containEql('the disk is gone'),
    );
  });
});
