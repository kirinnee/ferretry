/**
 * Work wiring E6, round 5, on the REAL stack: Board's planning tick on board.sqlite, the planner and the dispatcher, against
 * Loops' REAL taker, run store, rounds store, runner and service (the in-process worker-db double). The make task's work across an
 * emergency is ONE level-triggered rule: pause = the whole work ends politely, resume only through `plan.assign`, an explicit stop
 * wins, an interrupted or withdrawn pause leaves nothing for a later tick to strand.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { roundRolesSource } from '../../../../loops/daemon/lib/rounds/round-roles-source.ts';
import { workDispatchTaker } from '../../../../loops/daemon/lib/rounds/work-dispatch-taker.ts';
import { facts, HEAD_A } from '../../../../loops/tests/support/rounds-facts.ts';
import { NEED, type Rig, review, rig as roundsRig, toReviewing } from '../../../../loops/tests/support/rounds-rig.ts';
import type { TaskId } from '../../../contract/index.ts';
import { PROJECT } from '../../support/board.ts';
import { child, disposeRigs, roster, stored, top, world } from '../../support/work-dispatch-world.ts';

afterEach(disposeRigs);

const LINT = { kind: 'read' as const, checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' as const }] };

/** A mutable config: a test raises the capacity between ticks (the planner parses it afresh each tick). */
const capacity = (max: number) => ({ capacity: { defaultProject: { maxRunning: max }, machine: { maxRunning: 12 } } });

/**
 * F12 is a make task held by the helper `fy-lead` (the run's own lead), one reviewer live in round 1, and F13 an urgent emergency
 * that needs a slot. Board's roster and Loops' fakes are kept as ONE roster (a role Loops started is a ferret the board sees live).
 */
const setup = async (max: number, extra: { helperStops?: boolean; lines?: string[] } = {}) => {
  const loops = await roundsRig();
  loops.fakes.task = facts({ holder: 'fy-lead' });
  const ferrets = roster(['lead', 'fy-lead']);
  const config = capacity(max);
  const made = await world(
    [
      top(),
      child('F12', { kind: 'make', starts: 1 }, { assignee: 'fy-lead' }),
      child('F13', { emergency: true, priority: 'urgent' }),
    ],
    config,
    ferrets,
  );
  if (extra.helperStops === false)
    ferrets.ferrets.stop = async (ferret: string) => void ferrets.calls.stops.push(ferret);
  const taker = workDispatchTaker({
    get: async () => await loops.run(),
    stopRun: async (run, reason) => await loops.runner.stopRun(run, reason),
    pauseAfterRound: async run => await loops.runner.pauseAfterRound(run),
    restartRun: async run => await loops.service().restart(run),
  });
  made.takers.push(taker);
  const source = roundRolesSource(loops.rounds);
  // Loops files its runs under the board's `unfiled`; the rig's roles are the project's own here
  made.sources.push({
    liveRoles: async roster => (await source.liveRoles(roster)).map(row => ({ ...row, project: PROJECT })),
  });
  /** Loops' own tick, then the roster learns which role ferrets Loops started and which ended. */
  const loopsTick = async (n = 1): Promise<void> => {
    await loops.ticks(n);
    for (const request of loops.fakes.started) {
      const ferret = `fy-${request.requestId.split(':').slice(2).join('-')}`;
      if (loops.fakes.standings.get(ferret) === 'live') ferrets.live.add(ferret);
      else ferrets.live.delete(ferret);
    }
  };
  const live = (): string[] => [...ferrets.live].sort();
  return { loops, ferrets, made, config, loopsTick, live, taker };
};

/** A role ferret ends: Loops sees it ended and the board's roster drops it. */
const endRole = async (s: { loops: Rig; ferrets: { live: Set<string> } }, ferret: string): Promise<void> => {
  s.loops.fakes.end(ferret);
  s.ferrets.live.delete(ferret);
};

/** Ticks Loops until round `n` has closed (the run is then held for one tick, and the next tick ends it). */
const untilClosed = async (r: Rig, tick: () => Promise<void>, n = 1): Promise<void> => {
  for (let each = 0; each < 10; each += 1) {
    if ((await r.round(n))?.state === 'closed') return;
    await tick();
  }
  throw new Error(`round ${String(n)} did not close`);
};

describe('a make task across an emergency, on board.sqlite with the real Loops', () => {
  it('should pause the WHOLE work: helper stopped with its round asked to end, the emergency starts once the roles are gone (cap 1)', async () => {
    // Arrange
    const s = await setup(1);
    const reviewer = await toReviewing(s.loops, HEAD_A);
    s.ferrets.live.add(reviewer);

    // Act
    const first = await s.made.planner.tick();

    // Assert: the helper is stopped the SAME tick the round is asked to end; the emergency waits for the round's roles
    should(first.dispatch?.paused[0]).deepEqual({ task: 'F12', for: 'F13' });
    should(s.ferrets.calls.stops).containEql('fy-lead');
    should((await s.loops.run())?.pause).equal('after-round');
    should(first.dispatch?.started).deepEqual([]);
    should((await stored(s.made.rig, 'F12'))?.work?.paused).containDeep({ for: 'F13' });

    // Act: the round ends, Loops ends the run with the scheduler's own cause, the reviewer is gone
    await review(s.loops, reviewer, 1, HEAD_A, 'ready', [NEED]);
    s.loops.fakes.checks = LINT;
    await untilClosed(s.loops, async () => await s.loopsTick());
    await s.loopsTick(1);
    await endRole(s, reviewer);
    const ended = await s.loops.run();
    should(ended?.state).equal('stopped');
    should(ended?.reason).containEql('paused for an emergency');
    const second = await s.made.planner.tick();

    // Assert: the emergency starts; nothing of F12 is live
    should(second.dispatch?.started).deepEqual([{ task: 'F13', ferret: 'h-1' }]);
    should(s.live()).deepEqual(['h-1', 'lead']);
  });

  it('GPT r5 probe 1: an explicit stop of the rounds after the pause request is NEVER resumed (no second generation, the helper stays stopped)', async () => {
    // Arrange: the pause is requested, the round still runs (cap 2: helper + reviewer hold it)
    const s = await setup(2);
    const reviewer = await toReviewing(s.loops, HEAD_A);
    s.ferrets.live.add(reviewer);
    const first = await s.made.planner.tick();
    should((await s.loops.run())?.pause).equal('after-round');
    // the helper stopped with the pause request, so its slot freed and the emergency started beside the finishing round
    should(first.dispatch?.started).deepEqual([{ task: 'F13', ferret: 'h-1' }]);

    // Act: the run's lead stops the rounds; the emergency ends; the plan gives F12 a slot again
    await s.loops.service().stop({ kind: 'ferret', ferret: 'fy-lead' }, 'F12', { reason: 'I stop these rounds' });
    await endRole(s, reviewer);
    await s.made.rig.store.write('F13' as TaskId, async current => ({
      task: {
        ...(current as never as { work: object }),
        work: { ...(current as never as { work: object }).work, stage: 'built' },
      } as never,
      result: null,
    }));
    s.ferrets.live.delete('h-1');
    s.ferrets.live.delete('fy-lead');
    // the plan fits the whole start of F12 (helper + builder + reviewer) once the cap allows it
    s.config.capacity.defaultProject.maxRunning = 3;
    const ticks = [];
    for (let each = 0; each < 3; each += 1) ticks.push(await s.made.planner.tick());

    // Assert: never resumed, never restarted; the task is parked once and the lead is told once
    const run = await s.loops.run();
    should([run?.state, run?.generation]).deepEqual(['stopped', 1]);
    should(s.ferrets.calls.resumes).deepEqual([]);
    should(ticks.flatMap(tick => tick.dispatch?.handedBack ?? [])).deepEqual([{ task: 'F12', why: 'rounds-stopped' }]);
    const parked = await stored(s.made.rig, 'F12');
    should([parked?.work?.stage, parked?.assignee, parked?.work?.paused]).deepEqual(['parked', null, undefined]);
    should(s.made.told.filter(each => each.message.includes('stopped on purpose'))).have.length(1);
    should(await s.loops.runs.active()).deepEqual([]);
  });

  it('GPT r5 probe 2: a daemon that died between the mark and the stop re-sends the stop, and the emergency starts when the slot frees', async () => {
    // Arrange: the mark is stored, the helper lives (the stop was never sent), its round runs
    const s = await setup(1, { helperStops: false });
    const reviewer = await toReviewing(s.loops, HEAD_A);
    s.ferrets.live.add(reviewer);
    await s.made.rig.store.write('F12' as TaskId, async current => ({
      task: {
        ...(current as never as { work: object }),
        work: {
          ...(current as never as { work: object }).work,
          paused: { at: '2026-10-30T10:00:00.000Z', for: 'F13' },
        },
      } as never,
      result: null,
    }));

    // Act: three ticks with the stop never landing, then it lands and the round ends
    const waiting = [];
    for (let each = 0; each < 3; each += 1) waiting.push(await s.made.planner.tick());
    const sent = s.ferrets.calls.stops.length;
    s.ferrets.live.delete('fy-lead');
    await review(s.loops, reviewer, 1, HEAD_A, 'ready', [NEED]);
    s.loops.fakes.checks = LINT;
    await untilClosed(s.loops, async () => await s.loopsTick());
    await s.loopsTick(1);
    await endRole(s, reviewer);
    const free = await s.made.planner.tick();

    // Assert: the stop was sent EVERY tick it was wanted (not once), the emergency never started while the helper lived, then it did
    should(sent).be.aboveOrEqual(3);
    should(waiting.flatMap(tick => tick.dispatch?.started ?? [])).deepEqual([]);
    should(free.dispatch?.started).deepEqual([{ task: 'F13', ferret: 'h-1' }]);
  });

  it('GPT r5 probe 3: a withdrawn emergency starts NOTHING outside plan.assign, and capacity is never exceeded (cap 1)', async () => {
    // Arrange: cap 1; F12's helper lives and its stop never lands; the round ends and Loops ends the run with the scheduler's cause
    const s = await setup(1, { helperStops: false });
    const reviewer = await toReviewing(s.loops, HEAD_A);
    s.ferrets.live.add(reviewer);
    await s.made.planner.tick();
    await review(s.loops, reviewer, 1, HEAD_A, 'ready', [NEED]);
    s.loops.fakes.checks = LINT;
    await untilClosed(s.loops, async () => await s.loopsTick());
    await s.loopsTick(1);
    await endRole(s, reviewer);
    const before = { started: s.loops.fakes.started.length, live: s.live() };
    should((await s.loops.run())?.state).equal('stopped');

    // Act: the emergency is withdrawn (it is done), and ticks go by
    await s.made.rig.store.write('F13' as TaskId, async current => ({
      task: {
        ...(current as never as { work: object }),
        work: { ...(current as never as { work: object }).work, stage: 'built' },
      } as never,
      result: null,
    }));
    const ticks = [];
    for (let each = 0; each < 3; each += 1) {
      ticks.push(await s.made.planner.tick());
      await s.loopsTick(2);
    }

    // Assert: not a single start of any kind (no builder, no restart, no new helper), the stale mark is taken back
    should(s.loops.fakes.started).have.length(before.started);
    should(s.live()).deepEqual(before.live);
    should((await s.loops.run())?.generation).equal(1);
    should(ticks.flatMap(tick => tick.dispatch?.ordered.filter(order => order.action === 'start') ?? [])).deepEqual([]);
    should(s.ferrets.calls.starts).deepEqual([]);
    should((await stored(s.made.rig, 'F12'))?.work?.paused).equal(undefined);
    should(s.live().length).be.belowOrEqual(2);
  });

  it('should resume a paused make task ONLY when the plan assigns it, with one helper and its round roles inside capacity (cap 2, then 3)', async () => {
    // Arrange: the emergency paused F12 (helper stopped, run ended with the scheduler's cause), then the emergency finished
    const config = 2;
    const s = await setup(config);
    const reviewer = await toReviewing(s.loops, HEAD_A);
    s.ferrets.live.add(reviewer);
    await s.made.planner.tick();
    await review(s.loops, reviewer, 1, HEAD_A, 'ready', [NEED]);
    s.loops.fakes.checks = LINT;
    await untilClosed(s.loops, async () => await s.loopsTick());
    await s.loopsTick(1);
    await endRole(s, reviewer);
    should((await s.loops.run())?.state).equal('stopped');
    // a task nobody gave a slot to is never started: tighten the cap below the whole start (helper + builder + reviewer = 3), tick, none
    s.config.capacity.defaultProject.maxRunning = 2;
    await s.made.rig.store.write('F13' as TaskId, async current => ({
      task: {
        ...(current as never as { work: object }),
        work: { ...(current as never as { work: object }).work, stage: 'built' },
      } as never,
      result: null,
    }));
    s.ferrets.live.delete('h-1');
    const tight = [];
    for (let each = 0; each < 2; each += 1) tight.push(await s.made.planner.tick());
    should(tight.flatMap(tick => tick.dispatch?.resumed ?? [])).deepEqual([]);
    should(s.ferrets.calls.resumes).deepEqual([]);
    should((await s.loops.run())?.generation).equal(1);

    // Act: the plan fits the WHOLE start (helper + builder or fixer + its reviewer = 3)
    s.config.capacity.defaultProject.maxRunning = 3;
    const back = await s.made.planner.tick();
    await s.loopsTick(3);

    // Assert: the SAME helper is resumed, ONE fresh run starts, and live ferrets of the project never exceed the cap
    should(back.dispatch?.resumed).deepEqual([{ task: 'F12', ferret: 'fy-lead' }]);
    should(back.dispatch?.started).deepEqual([]);
    should(s.ferrets.calls.resumes).deepEqual(['fy-lead']);
    should((await s.loops.run())?.generation).equal(2);
    should(s.live().filter(each => each !== 'lead').length).be.belowOrEqual(3);
    should((await stored(s.made.rig, 'F12'))?.work?.paused).equal(undefined);
  });
});
