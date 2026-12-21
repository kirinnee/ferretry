/**
 * Work wiring E6 on the real store: the planning tick ACTS on its plan. A helper is started under its topic lead, the task is
 * handed to it in the same stored row; a start that crashed before it was recorded replays as ONE ferret; a failed task's helper
 * is stopped and the freed slot goes to the next task in the SAME tick; a helper that ended is replaced or the task goes to its lead.
 * (Emergency preemption is the follow-up E6p.)
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId, WorkBlock } from '../../../contract/index.ts';
import { WorkUnitsRead } from '../../../daemon/lib/work/units-read.ts';
import { WorkTrainsRead } from '../../../daemon/lib/work/trains-read.ts';
import { FakeProjects, MACHINE, NOW } from '../../support/board.ts';
import { HandOverSender } from '../../../daemon/adapters/hand-over-send.ts';
import type { HandOver } from '../../../daemon/lib/work/intent.ts';
import { workPlanner } from '../../../daemon/work-wiring.ts';
import { child, clock, disposeRigs, roster, stored, top, world } from '../../support/work-dispatch-world.ts';

afterEach(disposeRigs);

describe('the planning tick that acts, on board.sqlite', () => {
  it('should start a helper under its topic lead and store the hand-over, then start nothing the next tick', async () => {
    // Arrange
    const { rig, planner, ferrets } = await world([top(), child('F2')]);

    // Act
    const first = await planner.tick();
    const second = await planner.tick();

    // Assert
    should(first.dispatch?.started).deepEqual([{ task: 'F2', ferret: 'h-1' }]);
    const task = await stored(rig, 'F2');
    should(task?.assignee).equal('h-1');
    should(task?.work?.launches).equal(1);
    should(task?.work?.stage).equal('work');
    should(task?.history.at(-1)).containDeep({ type: 'assigned', to: 'h-1', actor: { kind: 'daemon' } });
    should(second.dispatch?.started).deepEqual([]);
    should(ferrets.calls.starts).deepEqual(['work:F2:1']);
  });

  it('should keep the launched helper on the task row and in the reconciler’s read for as long as it lives, and drop it once it is gone (the replacement is the one recorded)', async () => {
    // Arrange
    const { rig, planner, ferrets } = await world([top(), child('F2')]);

    // Act
    await planner.tick();
    const held = await stored(rig, 'F2');
    const read = (await rig.store.openIntents()).map(task => task.id);
    ferrets.live.delete('h-1');
    await planner.tick();

    // Assert: the closed intent no longer puts the task in the read; the record of a live helper does
    should(held?.work?.helpers).deepEqual([{ key: 'work:F2:1', ferret: 'h-1' }]);
    should(read).containEql('F2');
    should((await stored(rig, 'F2'))?.work?.helpers).deepEqual([{ key: 'work:F2:2', ferret: 'h-2' }]);
  });

  /** A store whose `n`-th write to F2 (from 1) dies: the daemon was killed in the middle of the tick. */
  const dyingAt = (store: Awaited<ReturnType<typeof world>>['rig']['store'], n: number) => {
    let writes = 0;
    return new Proxy(store, {
      get: (target, property, receiver) =>
        property === 'write'
          ? async (id: TaskId, decide: never, ...rest: never[]) => {
              if (id === 'F2' && ++writes === n) throw new Error('the daemon died');
              return await Reflect.get(target, property, receiver).call(target, id, decide, ...rest);
            }
          : (Reflect.get(target, property, receiver).bind?.(target) ?? Reflect.get(target, property, receiver)),
    });
  };

  it('should launch NOTHING when the daemon dies before the intent is committed, and ONE ferret once it is', async () => {
    // Arrange: the first daemon's write of the intent never lands
    const { rig, needs, dispatch, ferrets } = await world([top(), child('F2')]);

    // Act
    const crashed = await workPlanner(needs(dyingAt(rig.store, 1) as never), dispatch)
      .tick()
      .catch(() => undefined);
    const restarted = await workPlanner(needs(), dispatch).tick();

    // Assert: no intent, no ferret; then one intent, one ferret
    should(crashed?.dispatch?.started ?? []).deepEqual([]);
    should(ferrets.calls.starts).deepEqual(['work:F2:1']);
    should(restarted.dispatch?.started).deepEqual([{ task: 'F2', ferret: 'h-1' }]);
    should(ferrets.live.size).equal(2);
    should((await stored(rig, 'F2'))?.assignee).equal('h-1');
  });

  it('should make ONE ferret when the daemon dies after the start and before the commit, and the tick replays', async () => {
    // Arrange: the intent lands (write 1), the ferret is started, the commit (write 2) never lands
    const { rig, needs, dispatch, ferrets } = await world([top(), child('F2')]);

    // Act
    const crashed = await workPlanner(needs(dyingAt(rig.store, 2) as never), dispatch)
      .tick()
      .catch(() => undefined);
    const mid = await stored(rig, 'F2');
    const restarted = await workPlanner(needs(), dispatch).tick();

    // Assert: the intent is on the board and open, the ferret lives; the replay reads the SAME key and commits it
    should(crashed?.dispatch?.started ?? []).deepEqual([]);
    should(mid?.work?.intent).containDeep({ kind: 'start', key: 'work:F2:1' });
    should(mid?.work?.intent?.outcome).equal(undefined);
    should(mid?.assignee).equal(null);
    should(ferrets.live.size).equal(2);
    should(restarted.dispatch?.started).deepEqual([{ task: 'F2', ferret: 'h-1' }]);
    // the reservation of the key says the ferret lives, so the replay commits it and launches nothing again
    should(ferrets.calls.starts).deepEqual(['work:F2:1']);
    should(ferrets.live.size).equal(2);
    should((await stored(rig, 'F2'))?.assignee).equal('h-1');
    should((await stored(rig, 'F2'))?.work?.intent?.outcome).containDeep({ kind: 'done' });
  });

  it('should stop a failed task’s helper and give its slot to the next task in the same tick', async () => {
    // Arrange: one slot; F2's deadline passed while h-9 runs it, F3 waits
    const ferrets = roster(['lead', 'h-9']);
    const { rig, planner } = await world(
      [top(), child('F2', { deadline: NOW }, { assignee: 'h-9' }), child('F3')],
      { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 12 } } },
      ferrets,
    );

    // Act
    const out = await planner.tick();

    // Assert
    should(out.failed).deepEqual(['F2']);
    should((await stored(rig, 'F2'))?.work?.stage).equal('failed');
    should(ferrets.calls.stops).deepEqual(['h-9']);
    should(out.dispatch?.stopped).containDeep([{ task: 'F2', ferret: 'h-9' }]);
    should(out.dispatch?.started).deepEqual([{ task: 'F3', ferret: 'h-1' }]);
    should((await stored(rig, 'F3'))?.assignee).equal('h-1');
  });

  const ONE_SLOT = { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 12 } } };

  it('should REPLACE a helper that stopped without a pause once, and wait for no one: cap 1, dead F2 and ready F3', async () => {
    // Arrange: F2 is held by h-dead (not live, never paused), F3 is ready behind it
    const ferrets = roster(['lead']);
    const { rig, planner } = await world(
      [top(), child('F2', { priority: 'urgent' }, { assignee: 'h-dead' }), child('F3')],
      ONE_SLOT,
      ferrets,
    );

    // Act
    const first = await planner.tick();
    const second = await planner.tick();
    const third = await planner.tick();

    // Assert: F2 got a new helper on the next tick, F3 waits for a slot, nothing is refused twice
    should(first.dispatch?.started).deepEqual([{ task: 'F2', ferret: 'h-1' }]);
    should(first.dispatch?.closed).deepEqual([]);
    for (const tick of [second, third]) {
      should(tick.dispatch?.started).deepEqual([]);
      should(tick.dispatch?.closed).deepEqual([]);
    }
    should(ferrets.calls.starts).deepEqual(['work:F2:1']);
    const task = await stored(rig, 'F2');
    should(task?.assignee).equal('h-1');
    should(task?.history.at(-1)).containDeep({ text: 'h-dead ended without anyone choosing it; h-1 took the task' });
    should((await stored(rig, 'F3'))?.assignee).equal(null);
  });

  it('should hand a task to its lead ONCE when its helper signals done, and start the next task: F2 ONE start, F3 starts (GPT 1)', async () => {
    // Arrange: one slot; F2 is urgent, F3 waits; every helper "signals done" (ends completed) right after its tick
    const ferrets = roster(['lead']);
    const { rig, planner } = await world([top(), child('F2', { priority: 'urgent' }), child('F3')], ONE_SLOT, ferrets);

    // Act
    const ticks = [];
    for (let each = 0; each < 5; each++) {
      ticks.push(await planner.tick());
      for (const ferret of [...ferrets.live].filter(id => id.startsWith('h-'))) {
        ferrets.live.delete(ferret);
        ferrets.ends.set(ferret, 'completed');
      }
    }

    // Assert
    should(ferrets.calls.starts).deepEqual(['work:F2:1', 'work:F3:1']);
    // one helper each, one hand-back each: no endless chain of ferrets on F2 (before: h-1..h-5 on F2 and F3 never started)
    should((await stored(rig, 'F2'))?.work?.stage).equal('parked');
    const handed = await stored(rig, 'F2');
    // parked through Part A's moveTo, returning to the stage it left, and nobody holds it
    should([handed?.work?.stage, handed?.work?.resumeTo, handed?.assignee]).deepEqual(['parked', 'work', null]);
    should((await stored(rig, 'F3'))?.assignee).equal(null);
  });

  it('should not undo the owner’s stop of a helper: the task goes to its lead and F3 starts (GPT 1)', async () => {
    // Arrange
    const ferrets = roster(['lead']);
    const { rig, planner } = await world([top(), child('F2', { priority: 'urgent' }), child('F3')], ONE_SLOT, ferrets);

    // Act
    const ticks = [];
    for (let each = 0; each < 4; each++) {
      ticks.push(await planner.tick());
      for (const ferret of [...ferrets.live].filter(id => id.startsWith('h-'))) {
        ferrets.live.delete(ferret);
        ferrets.ends.set(ferret, 'stopped');
      }
    }

    // Assert
    should(ferrets.calls.starts).deepEqual(['work:F2:1', 'work:F3:1']);
    // each task got ONE helper (the owner stopped it), and each went back to the lead once
    should((await stored(rig, 'F2'))?.work?.stage).equal('parked');
    should((await stored(rig, 'F2'))?.work?.stage).equal('parked');
  });

  it('should replace a crashing helper up to 3 times, then hand the task to its lead and start F3 (GPT 1)', async () => {
    // Arrange: every helper crashes (it leaves the roster with no end cause)
    const ferrets = roster(['lead']);
    const { rig, planner } = await world([top(), child('F2', { priority: 'urgent' }), child('F3')], ONE_SLOT, ferrets);

    // Act
    const ticks = [];
    for (let each = 0; each < 8; each++) {
      ticks.push(await planner.tick());
      for (const ferret of [...ferrets.live].filter(id => id.startsWith('h-') && id !== 'h-5'))
        ferrets.live.delete(ferret);
    }

    // Assert: F2 got its first helper and three replacements, then went to the lead
    should(ferrets.calls.starts.filter(key => key.startsWith('work:F2'))).deepEqual([
      'work:F2:1',
      'work:F2:2',
      'work:F2:3',
      'work:F2:4',
    ]);
    should(
      (await stored(rig, 'F2'))?.history.some(each => each.type === 'note' && /failed 4 times/.test(each.text)),
    ).equal(true);
    should((await stored(rig, 'F2'))?.work?.stage).equal('parked');
    should(ferrets.calls.starts).containEql('work:F3:1');
  });

  /** A taker that knows an ACTIVE run of the tasks it names, by their start weight (the real Loops taker answers the same). */
  const runsOf = (weights: Record<string, number>) => ({
    dispatch: async () => ({ taken: false as const, why: 'no active rounds' }),
    startFerrets: async (task: string) => weights[task],
  });
  const caps = (project: number, machine = 12) => ({
    capacity: { defaultProject: { maxRunning: project }, machine: { maxRunning: machine } },
  });

  it.each([
    ['project', caps(3, 12)],
    ['machine', caps(12, 3)],
  ])(
    'r7 1: should start NOTHING on a place a pause would free: a heavier victim, an emergency and two ordinary tasks (cap on the %s 3)',
    async (_scope, config) => {
      // Arrange: F12 (a low make leaf, weight 3) holds the cap; F13 is an emergency; F14 and F15 are ordinary ready leaves
      const ferrets = roster(['lead', 'h-9']);
      const w = await world(
        [
          top(),
          child('F12', { kind: 'make', priority: 'low' }, { assignee: 'h-9' }),
          child('F13', { emergency: true }),
          child('F14'),
          child('F15'),
        ],
        config,
        ferrets,
      );
      w.takers.push(runsOf({ F12: 3 }));

      // Act
      const ticks = [await w.planner.tick(), await w.planner.tick()];

      // Assert: nothing is paused, stopped or started, so the cap holds
      for (const out of ticks) {
        should(out.plan?.preempt).deepEqual([]);
        should(out.dispatch?.started).deepEqual([]);
      }
      should(ferrets.calls.starts).deepEqual([]);
      should(ferrets.calls.stops).deepEqual([]);
      should([...ferrets.live].sort()).deepEqual(['h-9', 'lead']);
    },
  );

  it.each([
    ['project', caps(3, 12)],
    ['machine', caps(12, 3)],
  ])(
    'r7 2: should keep an active run reserved when its task has children: three ready children never start past the cap (%s 3)',
    async (_scope, config) => {
      // Arrange: F12 is a make PARENT with an active run (weight 3) held by its live holder, three leaves are ready under it
      const ferrets = roster(['lead', 'fy-lead']);
      const w = await world(
        [
          top(),
          child('F12', { kind: 'make' }, { assignee: 'fy-lead' }),
          child('F13', {}, { parent: { id: 'F12' } as never }),
          child('F14', {}, { parent: { id: 'F12' } as never }),
          child('F15', {}, { parent: { id: 'F12' } as never }),
        ],
        config,
        ferrets,
      );
      w.takers.push(runsOf({ F12: 3 }));

      // Act
      const ticks = [await w.planner.tick(), await w.planner.tick()];

      // Assert
      for (const out of ticks) should(out.dispatch?.started).deepEqual([]);
      should(ferrets.calls.starts).deepEqual([]);
    },
  );

  it('r7 2: should keep BOTH runs of one shared holder reserved (caps 4: the holder and two pending roles each)', async () => {
    // Arrange
    const ferrets = roster(['lead', 'fy-lead']);
    const w = await world(
      [
        top(),
        child('F12', { kind: 'make' }, { assignee: 'fy-lead' }),
        child('F13', { kind: 'make' }, { assignee: 'fy-lead' }),
        child('F14'),
      ],
      caps(4, 4),
      ferrets,
    );
    w.takers.push(runsOf({ F12: 3, F13: 3 }));

    // Act
    const out = await w.planner.tick();

    // Assert: 1 + 2 + 2 = 5 places are spoken for
    should(out.dispatch?.started).deepEqual([]);
    should(ferrets.calls.starts).deepEqual([]);
  });

  it.each(['make', 'watch'] as const)(
    'r7 3: should start the lower task beside an unheld %s task under cap 1, and keep the unheld one visible with its reason',
    async kind => {
      // Arrange: an urgent unheld F12 and a normal find-out F14, one place
      const ferrets = roster(['lead']);
      const w = await world(
        [top(), child('F12', { kind, priority: 'urgent' }), child('F14', { kind: 'find-out' })],
        ONE_SLOT,
        ferrets,
      );

      // Act
      const ticks = [await w.planner.tick(), await w.planner.tick(), await w.planner.tick()];

      // Assert: F14 starts on the first tick and every tick says why F12 waits
      should(ticks[0]?.dispatch?.started).deepEqual([{ task: 'F14', ferret: 'h-1' }]);
      for (const out of ticks)
        should(out.plan?.stalled.find(each => each.card === 'F12')).containDeep({ code: 'lead' });
      should(ferrets.calls.starts).deepEqual(['work:F14:1']);
    },
  );

  it('r7 4: should stop a task the SECOND sweep fails: F22 turns overdue while F21’s helper is being stopped (caps 2)', async () => {
    // Arrange: h-A holds the overdue F21, h-B holds F22 whose deadline passes while h-A's polite stop runs
    const ferrets = roster(['lead', 'h-A', 'h-B'], ferret => {
      if (ferret === 'h-A') clock.now = '2026-10-30T10:03:00.000Z';
    });
    const w = await world(
      [
        top(),
        child('F21', { deadline: NOW }, { assignee: 'h-A' }),
        child('F22', { deadline: '2026-10-30T10:02:00.000Z' }, { assignee: 'h-B' }),
        child('F23'),
        child('F24'),
      ],
      caps(2, 12),
      ferrets,
    );

    // Act
    const out = await w.planner.tick();
    const next = await w.planner.tick();

    // Assert: both failures are stopped in the one tick, and the next tick has nothing newly failed to stop
    should([...out.failed].sort()).deepEqual(['F21', 'F22']);
    should(ferrets.calls.stops).deepEqual(['h-A', 'h-B']);
    should(out.dispatch?.stopped).containDeep([
      { task: 'F21', ferret: 'h-A' },
      { task: 'F22', ferret: 'h-B' },
    ]);
    should(next.failed).deepEqual([]);
    should(ferrets.calls.stops).deepEqual(['h-A', 'h-B']);
  });

  it('r7 5: should never stop a lead for a failed task with no topic: the lead is told, and a helper under a topic is still stopped', async () => {
    // Arrange: a top-level overdue task with no topic, held by its owner's live lead (no parent in Ferrets)
    const ferrets = roster(['lead', 'owner-lead', 'h-9']);
    ferrets.parents.set('owner-lead', undefined);
    const w = await world(
      [
        top(),
        child('F12', { kind: 'make', deadline: NOW }, { parent: null as never, assignee: 'owner-lead' }),
        child('F13', { deadline: NOW }, { assignee: 'h-9' }),
      ],
      caps(12, 12),
      ferrets,
    );

    // Act
    const out = await w.planner.tick();

    // Assert
    should([...out.failed].sort()).deepEqual(['F12', 'F13']);
    should(ferrets.calls.stops).deepEqual(['h-9']);
    should(w.told.filter(each => each.ferret === 'owner-lead')).have.length(1);
    should((w.told.find(each => each.ferret === 'owner-lead') as { message: string }).message).containEql(
      'deadline passed',
    );
    should(ferrets.live.has('owner-lead')).equal(true);
  });

  it('should do nothing but plan, report and sweep while dispatch is OFF: no ferret started, stopped or ordered, the overdue task still fails', async () => {
    // Arrange: a ready task, an overdue task held by a live helper, a failed-make with a taker that would take an order
    const ferrets = roster(['lead', 'h-9']);
    const w = await world(
      [top(), child('F2', { deadline: NOW }, { assignee: 'h-9' }), child('F3'), child('F4', { kind: 'make' })],
      { dispatch: 'off', capacity: { defaultProject: { maxRunning: 3 }, machine: { maxRunning: 12 } } },
      ferrets,
    );
    w.takers.push({ dispatch: async () => ({ taken: true as const }), startFerrets: async () => 3 });

    // Act
    const ticks = [await w.planner.tick(), await w.planner.tick()];

    // Assert: the sweep failed F2 as it always does; nothing else acted
    should(ticks[0]?.failed).deepEqual(['F2']);
    should((await stored(w.rig, 'F2'))?.work?.stage).equal('failed');
    for (const out of ticks) {
      should(out.dispatch?.started).deepEqual([]);
      should(out.dispatchMode).equal('off');
    }
    should(ferrets.calls.starts).deepEqual([]);
    should(ferrets.calls.stops).deepEqual([]);
    should([...ferrets.live].sort()).deepEqual(['h-9', 'lead']);
    // the plan still says what WOULD start (a plain reading, as before dispatch existed)
    should(ticks[1]?.plan?.assign.map(each => each.card)).containEql('F3');
  });
});

describe('one agent per unit, on board.sqlite (W1)', () => {
  const room = (running: number) => ({
    capacity: { defaultProject: { maxRunning: running }, machine: { maxRunning: 12 } },
  });
  const claims = (id: string, files: string[], work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
    child(id, work, { files, ...over });

  it('should start an agent on every ready unit up to the cap, and one per unit however many steps are ready', async () => {
    // Arrange: three units (F2+F3 share a file, F4, F5), two places
    const { rig, planner, ferrets } = await world(
      [top(), claims('F2', ['a']), claims('F3', ['a']), claims('F4', ['b']), claims('F5', ['c'])],
      room(2),
    );

    // Act
    const first = await planner.tick();
    const second = await planner.tick();

    // Assert: F2 (unit a) and F4 (unit b) start; F3 waits behind F2, F5 waits for a place; the next tick starts nothing more
    should(first.dispatch?.started.map(each => each.task)).deepEqual(['F2', 'F4']);
    should(second.dispatch?.started).deepEqual([]);
    should(ferrets.calls.starts).deepEqual(['work:F2:1', 'work:F4:1']);
    should((await stored(rig, 'F3'))?.assignee).equal(null);
    should((await stored(rig, 'F3'))?.work?.stage).equal('stalled');
  });

  it('should hand a unit’s next step to the SAME agent: no new ferret, even with one place in all', async () => {
    // Arrange: h-9 built F2 and is idle but alive; F3 (same unit) is ready; F4 is another unit; one place, and h-9 holds it
    const ferrets = roster(['lead', 'h-9']);
    const { rig, planner, handed } = await world(
      [top(), claims('F2', ['a'], { stage: 'built' }, { assignee: 'h-9' }), claims('F3', ['a']), claims('F4', ['z'])],
      room(1),
      ferrets,
    );

    // Act
    const out = await planner.tick();

    // Assert: F3 is h-9's, nothing was started, h-9 was told; F4 waits for a place
    should(out.dispatch?.continued).deepEqual([{ task: 'F3', ferret: 'h-9' }]);
    should(out.dispatch?.started).deepEqual([]);
    should(ferrets.calls.starts).deepEqual([]);
    const f3 = await stored(rig, 'F3');
    should(f3?.assignee).equal('h-9');
    // a hand-over to a live ferret is no launch: it is the Mailbox's one send under the intent's key, and the assignment commits once it is delivered
    should(f3?.work?.launches ?? 0).equal(0);
    should(handed).containDeep([{ ferret: 'h-9', key: 'work-next:F3:1' }]);
    should(handed[0]?.message).containEql('next step of your unit');
    should(f3?.work?.intent).containDeep({ kind: 'continue', outcome: { kind: 'done' } });
    should((await stored(rig, 'F4'))?.work?.stage).equal('stalled');
  });

  it('should start a NEW agent for the next step when the unit’s agent is gone', async () => {
    // Arrange: h-9 ended after building F2
    const { rig, planner, ferrets } = await world(
      [top(), claims('F2', ['a'], { stage: 'built' }, { assignee: 'h-9' }), claims('F3', ['a'])],
      room(2),
      roster(['lead']),
    );

    // Act
    const out = await planner.tick();

    // Assert
    should(out.dispatch?.continued).deepEqual([]);
    should(out.dispatch?.started).deepEqual([{ task: 'F3', ferret: 'h-1' }]);
    should(ferrets.calls.starts).deepEqual(['work:F3:1']);
    should((await stored(rig, 'F3'))?.assignee).equal('h-1');
  });
});

describe('the units of the plan are W2’s own, on board.sqlite (E6h, W1 r1 4)', () => {
  it('should treat a proven file-only bridge (stored in the closed lane) as joining its two neighbours: ONE agent, not two', async () => {
    // Arrange: F2 is proven and claims a and b; F3 claims a, F4 claims b; the open board does not show F2
    const { planner, ferrets } = await world(
      [
        top(),
        child('F2', { stage: 'proven' }, { files: ['a', 'b'] }),
        child('F3', {}, { files: ['a'] }),
        child('F4', {}, { files: ['b'] }),
      ],
      { capacity: { defaultProject: { maxRunning: 8 }, machine: { maxRunning: 12 } } },
    );

    // Act
    const out = await planner.tick();

    // Assert: one agent for the one unit
    should(out.dispatch?.started.map(each => each.task)).deepEqual(['F3']);
    should(ferrets.calls.starts).deepEqual(['work:F3:1']);
  });

  it('should hand the next step to the agent of a finished predecessor (work -> done leaves its unit)', async () => {
    // Arrange: h-9 finished F2 (done) and is alive; F3 waits for F2 (freed) and is ready
    const ferrets = roster(['lead', 'h-9']);
    const { rig, planner } = await world(
      [
        top(),
        child('F2', { stage: 'done' }, { assignee: 'h-9', files: ['a'] }),
        child('F3', {}, { files: ['a'], dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] as never }),
      ],
      { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 12 } } },
      ferrets,
    );

    // Act
    const out = await planner.tick();

    // Assert
    should(out.dispatch?.continued).deepEqual([{ task: 'F3', ferret: 'h-9' }]);
    should(ferrets.calls.starts).deepEqual([]);
    should((await stored(rig, 'F3'))?.assignee).equal('h-9');
  });
});

it('should retain file-only continuity after completion without a dependency and leave W2 eligibility alone', async () => {
  // Arrange: completed F2 no longer appears in W2; its live helper is idle in this project.
  const ferrets = roster(['lead', 'h-9']);
  const { rig, planner } = await world(
    [top(), child('F2', { stage: 'done' }, { assignee: 'h-9', files: ['a.ts'] }), child('F3', {}, { files: ['a.ts'] })],
    { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 12 } } },
    ferrets,
  );

  // Act
  const out = await planner.tick();

  // Assert
  should(out.dispatch?.continued).deepEqual([{ task: 'F3', ferret: 'h-9' }]);
  should(ferrets.calls.starts).deepEqual([]);
  should((await stored(rig, 'F3'))?.assignee).equal('h-9');
});

it('should reconcile a failed make task with live round roles even when another task represents the helper’s held capacity', async () => {
  // Arrange: the failed task is closed, and a lower-id built task is the live helper's capacity representative.
  const ferrets = roster(['lead', 'h-9']);
  const { needs, dispatch, sources, takers } = await world(
    [top(), child('F2', { stage: 'built' }, { assignee: 'h-9' }), child('F3', { kind: 'make', deadline: NOW })],
    {},
    ferrets,
  );
  sources.push({ liveRoles: async () => [{ task: 'F3', ferret: 'h-9', project: top().projectId }] });
  let orders = 0;
  takers.push({
    dispatch: async () => {
      orders++;
      return { taken: true };
    },
  });
  const planner = workPlanner(needs(), dispatch);

  // Act: the sweep fails it in this tick and commits its stop in that same write; the reconciler orders the rounds stopped.
  await planner.tick();

  // Assert
  should(orders).equal(1);
});

const carrierWorld = async () => {
  const ferrets = roster(['lead', 'h-9']);
  const made = await world(
    [top(), child('F2', { stage: 'done' }, { assignee: 'h-9', files: ['a.ts'] }), child('F3', {}, { files: ['a.ts'] })],
    { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 12 } } },
    ferrets,
  );
  return made;
};

it('should WAIT, never replace or stop the carrier, while Conversation is off: an unreadable ledger is not "nothing was sent"', async () => {
  // Arrange: the Mailbox cannot be read, however long it stays that way
  const { ferrets, rig, needs, dispatch } = await carrierWorld();
  const off = new HandOverSender(() => undefined, { warn: () => undefined });
  const job = workPlanner(needs(), { ...dispatch, handOver: off });

  // Act
  for (const minutes of [1, 2, 4, 8, 16, 32]) {
    clock.now = new Date(Date.parse(clock.now) + minutes * 60_000).toISOString();
    await job.tick();
  }

  // Assert: the intent is open and unchanged in spirit, h-9 lives, nothing was started
  const f3 = await stored(rig, 'F3');
  should(f3?.work?.intent).containDeep({ kind: 'continue', key: 'work-next:F3:1', ferret: 'h-9' });
  should(f3?.work?.intent?.outcome).equal(undefined);
  should(f3?.assignee).equal(null);
  should(ferrets.calls.stops).deepEqual([]);
  should(ferrets.calls.starts).deepEqual([]);
});

it('should replace an unreachable idle carrier once the Mailbox has exhausted its retries, even with one project slot', async () => {
  // Arrange: a ledger that fails the send, is retried (a minute, two, four) and is exhausted at the fourth attempt
  const { ferrets, rig, needs, dispatch } = await carrierWorld();
  let attempts = 1;
  const ledger = (): { fate: 'failed'; retryAt: number } | { fate: 'exhausted' } =>
    attempts >= 4 ? { fate: 'exhausted' } : { fate: 'failed', retryAt: Date.parse(clock.now) };
  const failing: HandOver = {
    record: async () => ledger(),
    send: async () => ledger(),
    retrySend: async () => {
      attempts += 1;
      return ledger();
    },
  };
  const job = workPlanner(needs(), { ...dispatch, handOver: failing });

  // Act
  for (let tick = 0; tick < 4; tick += 1) {
    clock.now = new Date(Date.parse(clock.now) + 5 * 60_000).toISOString();
    await job.tick();
  }

  // Assert: the carrier was released (idle everywhere), and one real launch replaced it through the ordinary planner and its caps
  should(attempts).equal(4);
  should(ferrets.calls.stops).deepEqual(['h-9']);
  should(ferrets.calls.starts).deepEqual(['work:F3:2']);
  const f3 = await stored(rig, 'F3');
  should(f3?.assignee).equal('h-1');
  should(f3?.work?.launches).equal(1);
});

it.each(['off', 'on'] as const)(
  'should keep units and trains readable with quarantine notices while dispatch is %s, and require whole data only for dispatch',
  async mode => {
    // Arrange: a quarantined proven bridge is invisible to the open board, but belongs to W2.
    const w = await world(
      [
        top(),
        child('F2', { stage: 'proven' }, { files: ['a.ts', 'b.ts'] }),
        child('F3', {}, { files: ['a.ts'] }),
        child('F4', {}, { files: ['b.ts'] }),
      ],
      { dispatch: mode },
    );
    await w.rig.db.mutate({
      request: { caller: 'self', requestId: 'quarantine-bridge', digest: 'quarantine-bridge', result: 'null' },
      statements: [{ sql: "UPDATE tasks SET body = '{}' WHERE id = 'F2'" }],
    });

    // Act: both owner reads answer instead of throwing; only the dispatcher refuses incomplete data.
    const units = await new WorkUnitsRead({ store: w.rig.store, now: () => clock.now }).read();
    const trains = await new WorkTrainsRead({
      store: w.rig.store,
      projects: new FakeProjects(),
      machineId: () => MACHINE,
      now: () => clock.now,
    }).read();
    const tick = await w.planner.tick();

    // Assert
    should(units.unreadable).deepEqual(['F2']);
    should(units.units.map(unit => unit.tasks)).deepEqual([['F3'], ['F4']]);
    should(trains.unreadable).deepEqual(['F2']);
    should(w.ferrets.calls.starts).deepEqual([]);
    if (mode === 'on') should(tick.plan).equal(null);
    else should(tick.dispatch?.started).deepEqual([]);
  },
);
