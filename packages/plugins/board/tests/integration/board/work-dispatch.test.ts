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
  type TaskId,
  type WorkBlock,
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
  const ferrets = {
    list: async () => [...live].map(id => ({ id })),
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
      live.add(ferret);
      return { ok: true, value: ferret };
    },
  };
  return { live, calls, ferrets };
};

const world = async (tasks: readonly Task[], config: unknown = {}, ferrets = roster()) => {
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
    roundRoles: () => [],
    zone: 'UTC',
  });
  const dispatch: WorkDispatchNeeds = {
    ferrets: ferrets.ferrets as never,
    focus: async () => undefined,
    tell: async () => undefined,
    takers: () => [],
    bin: 'fy',
  };
  return { rig, ferrets, needs, dispatch, planner: workPlanner(needs(), dispatch) };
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
});
