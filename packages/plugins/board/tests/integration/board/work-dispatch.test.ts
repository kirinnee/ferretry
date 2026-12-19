/**
 * Work wiring E6 on the real store: the planning tick ACTS on its plan. A helper is started under its topic lead, the task is
 * handed to it in the same stored row; a start that crashed before it was recorded replays as ONE ferret; an emergency pauses a
 * lower helper (never a lead) and waits for it to stop; a failed task's helper is stopped and the freed slot goes to the next
 * task in the SAME tick.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  type BoardConfig,
  BoardConfigSchema,
  type Task,
  type RoundRolesSource,
  type TaskId,
  type WorkBlock,
  type WorkDispatchTaker,
} from '../../../contract/index.ts';
import { workPlanner, type WorkDispatchNeeds, type WorkPlannerNeeds } from '../../../daemon/work-wiring.ts';
import { lanes, MACHINE, NOW, PROJECT } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { TOPIC, workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const LATER = '2026-10-30T10:01:00.000Z';
const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const named = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
  ...workTask({ kind: 'find-out', triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }, over),
  id,
});
const top = (): Task => named('F1', { kind: 'make', stage: 'spec', topic: TOPIC });
const child = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  named(id, work, { parent: { id: 'F1' } as never, ...over });

/** A roster of ferrets that keeps what it was asked: a start is named by its request id, so the same name is the same ferret. */
const roster = (initial: string[] = ['lead']) => {
  const live = new Set(initial);
  const minted = new Map<string, string>();
  const calls = { starts: [] as string[], stops: [] as string[], resumes: [] as string[] };
  /** How a ferret that is gone ended (Ferrets' end cause): none says a crash. */
  const ends = new Map<string, 'completed' | 'stopped'>();
  /** What a resume of a ferret answers when it is refused (a ferret absent here resumes). */
  const refusals = new Map<string, string>();
  const ferrets = {
    list: async () => [...live].map(id => ({ id })),
    get: async (id: string) =>
      live.has(id)
        ? { id, state: 'idle' }
        : ends.has(id)
          ? { id, state: 'stopped', cause: { kind: ends.get(id) } }
          : undefined,
    start: async (_request: unknown, _origin: unknown, call: { requestId: string }) => {
      calls.starts.push(call.requestId);
      if (!minted.has(call.requestId)) minted.set(call.requestId, `h-${String(minted.size + 1)}`);
      const id = minted.get(call.requestId) as string;
      live.add(id);
      return { ok: true, value: id };
    },
    stop: async (ferret: string) => {
      calls.stops.push(ferret);
      live.delete(ferret);
    },
    resume: async (ferret: string) => {
      calls.resumes.push(ferret);
      const refused = refusals.get(ferret);
      if (refused !== undefined) return { ok: false, error: { reason: refused } };
      live.add(ferret);
      return { ok: true, value: ferret };
    },
  };
  return { live, calls, ferrets, ends, refusals };
};

const world = async (tasks: readonly Task[], config: unknown = {}, ferrets = roster()) => {
  const told: { ferret: string; message: string }[] = [];
  /** Who runs rounds (the round-roles sources) and who takes a make task's orders: a test fills them. */
  const sources: RoundRolesSource[] = [];
  const takers: WorkDispatchTaker[] = [];
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const task of tasks) await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  const needs = (store: WorkPlannerNeeds['store'] = rig.store): WorkPlannerNeeds => ({
    kernel: {
      log: { warn: () => undefined },
      clock: { now: () => LATER, nowMs: () => Date.parse(LATER) },
      events: { publish: () => undefined },
    } as never,
    store,
    service: { laneSetsFor: async () => new Map([[PROJECT, lanes(PROJECT)]]) } as never,
    obligations: { openAll: async () => new Map() },
    ferrets: ferrets.ferrets as never,
    machineId: () => MACHINE,
    config: (): BoardConfig => BoardConfigSchema.parse({ work: config }),
    usage: () => undefined,
    projects: () => ({ find: async () => ({ path: '/work/p' }) }) as never,
    roundRoles: () => sources,
    zone: 'UTC',
  });
  const dispatch: WorkDispatchNeeds = {
    ferrets: ferrets.ferrets as never,
    focus: async () => undefined,
    tell: async (ferret, message) => void told.push({ ferret, message }),
    takers: () => takers,
    bin: 'fy',
  };
  return { rig, ferrets, needs, dispatch, sources, takers, told, planner: workPlanner(needs(), dispatch) };
};

const stored = async (rig: BoardDbRig, id: string): Promise<Task | undefined> => await rig.store.get(id as TaskId);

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

  it('should pause a lower helper for an emergency, never a lead, and start the emergency once the helper is gone', async () => {
    // Arrange: the one slot is held by helper h-9 on F2
    const ferrets = roster(['lead', 'h-9']);
    const { rig, planner } = await world(
      [top(), child('F2', {}, { assignee: 'h-9' }), child('F3', { emergency: true, priority: 'urgent' })],
      { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 12 } } },
      ferrets,
    );
    ferrets.ferrets.stop = async (ferret: string) => void ferrets.calls.stops.push(ferret);

    // Act
    const waiting = await planner.tick();
    ferrets.live.delete('h-9');
    const started = await planner.tick();

    // Assert
    should(waiting.dispatch?.paused).deepEqual([{ task: 'F2', for: 'F3' }]);
    should(waiting.dispatch?.started).deepEqual([]);
    should(ferrets.calls.stops).deepEqual(['h-9']);
    should((await stored(rig, 'F2'))?.work?.paused).containDeep({ for: 'F3' });
    should((await stored(rig, 'F2'))?.assignee).equal('h-9');
    should(started.dispatch?.started).deepEqual([{ task: 'F3', ferret: 'h-1' }]);
    should(ferrets.calls.stops).not.containEql('lead');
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

  it.each([
    ['no taker', [] as WorkDispatchTaker[]],
    ['a taker with no active rounds', [{ dispatch: async () => ({ taken: false as const, why: 'no active rounds' }) }]],
  ])(
    'should pause a make task a live helper holds, and start the emergency in the same tick (%s)',
    async (_name, takers) => {
      // Arrange: the one slot is a make task held by the live helper h-9, an emergency waits
      const ferrets = roster(['lead', 'h-9']);
      const {
        rig,
        planner,
        takers: wired,
      } = await world(
        [
          top(),
          child('F2', { kind: 'make' }, { assignee: 'h-9' }),
          child('F3', { emergency: true, priority: 'urgent' }),
        ],
        ONE_SLOT,
        ferrets,
      );
      wired.push(...takers);

      // Act
      const out = await planner.tick();

      // Assert
      should(out.dispatch?.paused).deepEqual([{ task: 'F2', for: 'F3' }]);
      should(ferrets.calls.stops).deepEqual(['h-9']);
      should((await stored(rig, 'F2'))?.work?.paused).containDeep({ for: 'F3' });
      should(out.dispatch?.started).deepEqual([{ task: 'F3', ferret: 'h-1' }]);
      should(out.dispatch?.refused).deepEqual([]);
    },
  );

  it('should keep the emergency waiting while a make task’s round runs, then start it once its roles are gone', async () => {
    // Arrange: F2 is in a round (its reviewer r-1 is live, no helper), the taker takes the pause but its round has not ended
    const ferrets = roster(['lead', 'r-1']);
    const { rig, planner, sources, takers } = await world(
      [top(), child('F2', { kind: 'make' }), child('F3', { emergency: true, priority: 'urgent' })],
      ONE_SLOT,
      ferrets,
    );
    let rolesOf: { task: string; ferret: string; project: string }[] = [
      { task: 'F2', ferret: 'r-1', project: (await stored(rig, 'F2'))?.projectId ?? '' },
    ];
    sources.push({ liveRoles: async () => rolesOf as never });
    const orders: string[] = [];
    takers.push({
      dispatch: async order => {
        orders.push(order.action);
        return { taken: true as const, running: true };
      },
    });

    // Act
    const waiting = await planner.tick();
    const still = await planner.tick();
    ferrets.live.delete('r-1');
    rolesOf = [];
    const ended = await planner.tick();

    // Assert: the pause is taken, the round is not cut short, and nothing starts until the roles are gone
    should(waiting.dispatch?.paused).deepEqual([{ task: 'F2', for: 'F3' }]);
    should(waiting.dispatch?.started).deepEqual([]);
    should(still.dispatch?.started).deepEqual([]);
    should(ferrets.calls.stops).deepEqual([]);
    should(orders.every(action => action === 'pause')).equal(true);
    should(ended.dispatch?.started).deepEqual([{ task: 'F3', ferret: 'h-1' }]);
  });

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

  it('should decide a refused resume ONCE and start F3: the pause clears and the task goes to its lead (GPT 2)', async () => {
    // Arrange: F2 is paused, its helper h-9 is gone and its resume is refused; F3 is ready, one slot
    const ferrets = roster(['lead']);
    ferrets.ends.set('h-9', 'stopped');
    ferrets.refusals.set('h-9', 'the owner cut off this ferret; a confirmed owner resume is required');
    const { rig, planner } = await world(
      [
        top(),
        child('F2', { priority: 'urgent', paused: { at: NOW, for: 'F9' }, starts: 1 }, { assignee: 'h-9' }),
        child('F3'),
      ],
      ONE_SLOT,
      ferrets,
    );

    // Act
    const ticks = [await planner.tick(), await planner.tick(), await planner.tick()];

    // Assert
    should(ferrets.calls.resumes).deepEqual(['h-9']);
    should(ticks.flatMap(tick => tick.dispatch?.refused ?? [])).have.length(1);
    should(ticks.flatMap(tick => tick.dispatch?.handedBack ?? [])).deepEqual([{ task: 'F2', why: 'paused' }]);
    should((await stored(rig, 'F2'))?.work?.paused).equal(undefined);
    should(ferrets.calls.starts).deepEqual(['work:F3:0']);
  });

  it('should start an emergency once a make task’s round ended: its run is STOPPED, and the make task resumes with a fresh start (Opus 2)', async () => {
    // Arrange: F2 is a make task held by the live helper h-9, its round already ended; F3 is the emergency
    const ferrets = roster(['lead', 'h-9']);
    const {
      rig,
      planner,
      takers: wired,
    } = await world(
      [top(), child('F2', { kind: 'make' }, { assignee: 'h-9' }), child('F3', { emergency: true, priority: 'urgent' })],
      ONE_SLOT,
      ferrets,
    );
    const orders: string[] = [];
    wired.push({ dispatch: async order => (orders.push(`${order.action}:${order.task}`), { taken: true as const }) });

    // Act
    const emergency = await planner.tick();

    // Assert: the helper is marked and stopped, the slot really freed and F3 starts in the same tick
    should(orders).deepEqual(['pause:F2', 'stop:F2']);
    should(emergency.dispatch?.paused).deepEqual([{ task: 'F2', for: 'F3' }]);
    should(ferrets.calls.stops).deepEqual(['h-9']);
    should((await stored(rig, 'F2'))?.work?.paused).containDeep({ for: 'F3' });
    should(emergency.dispatch?.started).deepEqual([{ task: 'F3', ferret: 'h-1' }]);

    // Act: the emergency is over, its helper leaves, the plan gives F2 back
    await rig.store.write('F3' as TaskId, async current => {
      const done = { ...(current as Task), work: { ...(current as Task).work, stage: 'built' as const } };
      return { task: done as Task, result: null };
    });
    ferrets.live.delete('h-1');
    const back = await planner.tick();

    // Assert: the ferret goes on AND an ordinary start goes to the taker
    should(back.dispatch?.resumed).deepEqual([{ task: 'F2', ferret: 'h-9' }]);
    should(orders).containEql('start:F2');
    should((await stored(rig, 'F2'))?.work?.paused).equal(undefined);
  });

  it('should never leave a run held under a replaced holder: probe A on the real store (the new helper’s own start is not a 409)', async () => {
    // Arrange: F2 is a make task held by the live helper h-9; F3 is the emergency; the taker is a Loops-like run
    const ferrets = roster(['lead', 'h-9']);
    const run = { state: 'active', pause: 'none', roundRunning: true };
    const {
      rig,
      planner,
      takers: wired,
    } = await world(
      [
        top(),
        child('F2', { kind: 'make', starts: 1 }, { assignee: 'h-9' }),
        child('F3', { emergency: true, priority: 'urgent' }),
      ],
      ONE_SLOT,
      ferrets,
    );
    const orders: string[] = [];
    wired.push({
      dispatch: async order => {
        orders.push(`${order.action}:${order.task}`);
        if (order.action === 'start') return { taken: false as const, why: 'no round plan' };
        if (order.action === 'stop') {
          run.state = 'stopped';
          return { taken: true as const };
        }
        run.pause = 'held';
        return run.roundRunning ? { taken: true as const, running: true } : { taken: true as const };
      },
    });

    // Act: tick 1 asks for the pause while the round runs; the round ends; tick 2 stops the run and the helper
    await planner.tick();
    run.roundRunning = false;
    const second = await planner.tick();

    // Assert: the run is stopped (never held), so a later helper's own start is taken
    should(orders).deepEqual(['pause:F2', 'pause:F2', 'stop:F2']);
    should(run.state).equal('stopped');
    should(second.dispatch?.started).deepEqual([{ task: 'F3', ferret: 'h-1' }]);

    // Act: the emergency ends, the paused helper's resume is refused and it had crashed: a new helper takes F2
    await rig.store.write('F3' as TaskId, async current => {
      const done = { ...(current as Task), work: { ...(current as Task).work, stage: 'built' as const } };
      return { task: done as Task, result: null };
    });
    ferrets.live.delete('h-1');
    ferrets.refusals.set('h-9', 'its pane is gone');
    const third = await planner.tick();

    // Assert: replaced under the next key, and nothing held is left for it to meet
    should(third.dispatch?.started).deepEqual([{ task: 'F2', ferret: 'h-2' }]);
    should(run.state).equal('stopped');
    should((await stored(rig, 'F2'))?.assignee).equal('h-2');
  });
});
