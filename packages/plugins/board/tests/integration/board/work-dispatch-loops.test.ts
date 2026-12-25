/**
 * Work wiring E6 on the REAL stack: Board's planning tick on board.sqlite, the planner and the dispatcher, against Loops' REAL taker,
 * run store, rounds store and engine (the in-process worker-db double).
 *
 * What the board owes a make task's rounds: the plan reserves the WHOLE weight of an active run (its helper, its builder or fixer and
 * its reviewers) from the moment the helper holds the task until the run ends, so a role Loops has not launched yet (between two Board
 * ticks, or between two rounds) is never handed to another task and a cap is never exceeded. A failed task has its real rounds stopped.
 * (Emergency preemption is the follow-up E6p.)
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { courseSource } from '../../../../loops/daemon/lib/course-source.ts';
import { workDispatchTaker } from '../../../../loops/daemon/lib/rounds/work-dispatch-taker.ts';
import { SHOWN_COMMANDS } from '../../../../loops/contract/shown-commands.ts';
import { facts } from '../../../../loops/tests/support/rounds-facts.ts';
import { act, PROVED, rebuildRig } from '../../../../loops/tests/support/rebuild-rig.ts';
import { roundStartCommand } from '../../../daemon/lib/work/rounds-by-hand.ts';
import { NOW, PROJECT } from '../../support/board.ts';
import { child, disposeRigs, roster, stored, top, world } from '../../support/work-dispatch-world.ts';

afterEach(disposeRigs);

describe('the command a ferret is told after the owner’s yes', () => {
  it('should be the one Loops shows, which its own test types for real', () => {
    should(roundStartCommand('F12')).equal(SHOWN_COMMANDS.roundStart('F12'));
  });
});

const capacity = (project: number, machine = 12, dispatch: 'on' | 'off' = 'on') => ({
  dispatch,
  capacity: { defaultProject: { maxRunning: project }, machine: { maxRunning: machine } },
});

/**
 * F12 is a make task held by the helper `fy-lead` (the run's own lead), with an ACTIVE run (builder + one reviewer: a start weight of 3),
 * and F13 and F14 are two plain tasks that want a slot. Board's roster and Loops' fakes are kept as ONE roster (a role Loops started is a
 * ferret the board sees live).
 */
const setup = async (
  config: ReturnType<typeof capacity>,
  over: { deadline?: string; kids?: boolean; busy?: readonly string[] } = {},
) => {
  const loops = await rebuildRig(
    fakes => {
      fakes.task = facts({ holder: 'fy-lead' });
    },
    { folder: '/work/lead', runtimes: { builder: 'claude-build', reviewers: ['codex-review'] }, loop: 'rebuild' },
  );
  const ferrets = roster(['lead', 'fy-lead', ...(over.busy ?? [])]);
  const made = await world(
    [
      top(),
      child(
        'F12',
        { kind: 'make', launches: 1, ...(over.deadline === undefined ? {} : { deadline: over.deadline }) },
        { assignee: 'fy-lead' },
      ),
      child('F13', {}, { assignee: over.busy?.[0] ?? null }),
      child('F14', {}, { assignee: over.busy?.[1] ?? null }),
      // the same run may be a PARENT: its children are ready beside it, and the run's reservation does not care
      ...(over.kids === true ? ['F15', 'F16', 'F17'].map(id => child(id, {}, { parent: { id: 'F12' } as never })) : []),
    ],
    config,
    ferrets,
  );
  made.takers.push(
    workDispatchTaker({
      get: async () => await loops.run(),
      stopRun: async (_run, reason) => await loops.stop(reason),
    }),
  );
  const source = courseSource(loops.rounds, async () => [], { get: async () => await loops.run() });
  // Loops files its runs under the board's `unfiled`; the rig's roles are the project's own here
  made.sources.push({
    workers: async roster => ((await source.workers?.(roster)) ?? []).map(row => ({ ...row, project: PROJECT })),
  });
  /** Loops' own tick, then the roster learns which role ferrets Loops started and which ended. */
  const loopsTick = async (n = 1): Promise<void> => {
    for (let each = 0; each < n; each += 1) await loops.tick();
    for (const { ferret, state } of loops.fakes.seated) {
      if (state === 'live') ferrets.live.add(ferret);
      else ferrets.live.delete(ferret);
    }
  };
  /** The ferrets of the project that count against its cap: every live ferret but the topic's lead. */
  const working = (): string[] => [...ferrets.live].filter(id => id !== 'lead').sort();
  return { loops, ferrets, made, loopsTick, working };
};

describe('the capacity a make task’s rounds hold, on board.sqlite with the real Loops', () => {
  it('should hand the roles Loops has not launched yet to NO other task: two Board ticks, then Loops launches them, project cap 3 is never 4', async () => {
    // Arrange: only the helper lives; its builder and reviewer are still to launch
    const s = await setup(capacity(3));
    should((await s.loops.run())?.state).equal('active');

    // Act: two Board ticks before Loops moves, then Loops launches a role, then Board ticks again
    const before = [await s.made.planner.tick(), await s.made.planner.tick()];
    await s.loopsTick(2);
    const after = await s.made.planner.tick();

    // Assert: F13 and F14 were never started, and the project never held more than 3 ferrets
    for (const out of [...before, after]) should(out.dispatch?.started).deepEqual([]);
    should(s.working().length).belowOrEqual(3);
    should((await stored(s.made.rig, 'F13'))?.assignee).equal(null);
    should((await stored(s.made.rig, 'F14'))?.assignee).equal(null);
  });

  it.each([
    ['project', capacity(3)],
    ['machine', capacity(12, 3)],
  ])(
    'r7 2: should hold the run’s reservation when its task is a PARENT with three ready children: the real loop never makes a fourth worker (%s cap 3)',
    async (_scope, config) => {
      // Arrange: F12 holds an active run and has three ready children; F13 and F14 are its siblings
      const s = await setup(config, { kids: true });
      const before = [await s.made.planner.tick(), await s.made.planner.tick()];

      // Act: Loops launches the run's roles, Board ticks again
      await s.loopsTick(2);
      const after = await s.made.planner.tick();

      // Assert: no child and no sibling was started, and at most 3 workers ever lived
      for (const out of [...before, after]) should(out.dispatch?.started).deepEqual([]);
      should(s.working().length).belowOrEqual(3);
    },
  );

  it('should hold the same reservation ACROSS ROUNDS and under the MACHINE ceiling: the gap between two rounds is not a free slot (machine cap 3)', async () => {
    // Arrange: round 1 runs with its reviewer live
    const s = await setup(capacity(12, 3));
    await s.loopsTick();
    await act(s.loops, {});
    await s.loopsTick();
    should(s.loops.fakes.live('review:').length).equal(1);
    should((await s.made.planner.tick()).dispatch?.started).deepEqual([]);

    // Act: the round fails and closes, and round 2's builder has no place yet
    for (let each = 0; each < 10 && (await s.loops.rounds.round('F12', 1))?.state !== 'closed'; each += 1) {
      await act(s.loops, { review: () => ({ findings: [PROVED] }) });
      if (s.loops.fakes.seated.some(seat => seat.slot === 'dampener' && seat.state === 'ended'))
        s.loops.fakes.refusal = { kind: 'waits', why: 'every place is taken' };
      await s.loopsTick();
    }
    should((await s.loops.rounds.round('F12', 1))?.state).equal('closed');
    should(s.loops.fakes.live()).deepEqual([]);
    const between = await s.made.planner.tick();

    // Assert: the run is still active, so its whole weight stays reserved: nothing else starts, the machine never holds more than 3
    should((await s.loops.run())?.state).equal('active');
    should(between.dispatch?.started).deepEqual([]);
    s.loops.fakes.refusal = undefined;
    await s.loopsTick(2);
    should(s.loops.fakes.live('builder').map(seat => seat.round)).deepEqual([2]);
    should((await s.made.planner.tick()).dispatch?.started).deepEqual([]);
    should(s.working().length).belowOrEqual(3);
  });

  it('should free the reservation when the run ends: the helper alone holds one slot, so the two waiting tasks start (cap 3)', async () => {
    // Arrange: the whole weight is reserved
    const s = await setup(capacity(3));
    should((await s.made.planner.tick()).dispatch?.started).deepEqual([]);

    // Act: the run ends (its lead stops the rounds)
    await s.loops.stop('I stop these rounds');
    const out = await s.made.planner.tick();

    // Assert: F12's helper holds one slot, F13 and F14 take the other two, and the cap holds
    should(out.dispatch?.started.map(each => each.task)).deepEqual(['F13', 'F14']);
    should(s.working().length).belowOrEqual(3);
  });
});

describe('a run between two of its ferrets, on board.sqlite with the real Loops', () => {
  it.each(['on', 'off'] as const)(
    'should go on when a place is free, and never be stalled or ended while every place is taken (dispatch: %s)',
    async dispatch => {
      // Arrange: the builder is done, its lead has ended, and two other tasks hold both places
      const s = await setup(capacity(2, 12, dispatch), { busy: ['h-8', 'h-9'] });
      const { fakes } = s.loops;
      fakes.board.facts = async () => ({
        ...facts({ holder: 'fy-lead' }),
        stage: (await stored(s.made.rig, 'F12'))?.work?.stage as never,
      });
      await s.loops.tick();
      await act(s.loops, {});
      s.ferrets.live.delete('fy-lead');
      fakes.refusal = { kind: 'waits', why: 'every place is taken' };

      // Act: both look more than once while nothing is free
      const looks = [await s.made.planner.tick(), await s.made.planner.tick()];
      for (let each = 0; each < 3; each += 1) await s.loops.tick();
      should(fakes.live()).deepEqual([]);

      // Assert: the run stands, and its reviewer starts once a place is free
      for (const out of looks) should(out.stalled).deepEqual([]);
      should((await stored(s.made.rig, 'F12'))?.work?.stage).equal('work');
      should((await s.loops.run())?.state).equal('active');
      fakes.refusal = undefined;
      await s.loops.tick();
      should(fakes.live('review:').length).equal(1);
      should((await s.loops.run())?.state).equal('active');
    },
  );
});

describe('a failed make task, on board.sqlite with the real Loops', () => {
  it('should have its REAL rounds stopped, with the board’s words, and its helper stopped', async () => {
    // Arrange: F12's deadline passed while its helper and its run go on
    const s = await setup(capacity(3), { deadline: NOW });

    // Act
    const out = await s.made.planner.tick();

    // Assert
    should(out.failed).deepEqual(['F12']);
    const run = await s.loops.run();
    should(run?.state).equal('stopped');
    should(run?.reason).containEql('failed: its deadline passed');
    should(s.ferrets.calls.stops).containEql('fy-lead');
  });
});
