/**
 * Work wiring E6 on the real store: the planning tick ACTS on its plan. A helper is started under its topic lead, the task is
 * handed to it in the same stored row; a start that crashed before it was recorded replays as ONE ferret; a failed task's helper
 * is stopped and the freed slot goes to the next task in the SAME tick; a helper that ended is replaced or the task goes to its lead.
 * (Emergency preemption is the follow-up E6p.)
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { NOW } from '../../support/board.ts';
import { workPlanner } from '../../../daemon/work-wiring.ts';
import { child, disposeRigs, roster, stored, top, world } from '../../support/work-dispatch-world.ts';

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
    should(task?.work?.starts).equal(1);
    should(task?.work?.stage).equal('work');
    should(task?.history.at(-1)).containDeep({ type: 'assigned', to: 'h-1', actor: { kind: 'daemon' } });
    should(second.dispatch?.started).deepEqual([]);
    should(ferrets.calls.starts).deepEqual(['work:F2:0']);
  });

  it('should make ONE ferret when the daemon dies after the start and the tick replays', async () => {
    // Arrange: the first daemon's write of the hand-over never lands
    const { rig, needs, dispatch, ferrets } = await world([top(), child('F2')]);
    const dying = new Proxy(rig.store, {
      get: (target, property, receiver) =>
        property === 'write'
          ? async (id: TaskId, decide: never, ...rest: never[]) => {
              if (id === 'F2') throw new Error('the daemon died');
              return await Reflect.get(target, property, receiver).call(target, id, decide, ...rest);
            }
          : (Reflect.get(target, property, receiver).bind?.(target) ?? Reflect.get(target, property, receiver)),
    });

    // Act
    const crashed = await workPlanner(needs(dying as never), dispatch).tick();
    const restarted = await workPlanner(needs(), dispatch).tick();

    // Assert
    should(crashed.dispatch?.started).deepEqual([]);
    should(restarted.dispatch?.started).deepEqual([{ task: 'F2', ferret: 'h-1' }]);
    should(ferrets.calls.starts).deepEqual(['work:F2:0', 'work:F2:0']);
    should(ferrets.live.size).equal(2);
    should((await stored(rig, 'F2'))?.assignee).equal('h-1');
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
    should(out.dispatch?.stopped).deepEqual([{ task: 'F2', ferret: 'h-9' }]);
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
    should(first.dispatch?.refused).deepEqual([]);
    for (const tick of [second, third]) {
      should(tick.dispatch?.started).deepEqual([]);
      should(tick.dispatch?.refused).deepEqual([]);
    }
    should(ferrets.calls.starts).deepEqual(['work:F2:0']);
    const task = await stored(rig, 'F2');
    should(task?.assignee).equal('h-1');
    should(task?.history.at(-1)).containDeep({ text: 'h-dead ended without anyone choosing it; h-1 took the task' });
    should((await stored(rig, 'F3'))?.assignee).equal(null);
  });

  it('should hand a task to its lead ONCE when its helper signals done, and start the next task: F2 ONE start, F3 starts (GPT 1)', async () => {
    // Arrange: one slot; F2 is urgent, F3 waits; every helper "signals done" (ends completed) right after its tick
    const ferrets = roster(['lead']);
    const { rig, planner, told } = await world(
      [top(), child('F2', { priority: 'urgent' }), child('F3')],
      ONE_SLOT,
      ferrets,
    );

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
    should(ferrets.calls.starts).deepEqual(['work:F2:0', 'work:F3:0']);
    // one helper each, one hand-back each: no endless chain of ferrets on F2 (before: h-1..h-5 on F2 and F3 never started)
    should(ticks.flatMap(tick => tick.dispatch?.handedBack ?? [])).deepEqual([
      { task: 'F2', why: 'finished' },
      { task: 'F3', why: 'finished' },
    ]);
    const handed = await stored(rig, 'F2');
    // parked through Part A's moveTo, returning to the stage it left, and nobody holds it
    should([handed?.work?.stage, handed?.work?.resumeTo, handed?.assignee]).deepEqual(['parked', 'work', null]);
    should(told.filter(each => each.message.includes('&F2'))).have.length(1);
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
    should(ferrets.calls.starts).deepEqual(['work:F2:0', 'work:F3:0']);
    // each task got ONE helper (the owner stopped it), and each went back to the lead once
    should(ticks.flatMap(tick => tick.dispatch?.handedBack ?? [])).deepEqual([
      { task: 'F2', why: 'stopped' },
      { task: 'F3', why: 'stopped' },
    ]);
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
      'work:F2:0',
      'work:F2:1',
      'work:F2:2',
      'work:F2:3',
    ]);
    should(ticks.flatMap(tick => tick.dispatch?.handedBack ?? [])).deepEqual([{ task: 'F2', why: 'failed' }]);
    should((await stored(rig, 'F2'))?.work?.stage).equal('parked');
    should(ferrets.calls.starts).containEql('work:F3:0');
  });
});
