/**
 * Breaker B (r12 3, 4, 5): a preview IS the tick, run through a recording. The property below builds small random boards and
 * says the preview's report equals the report of a tick run on a copy of the same board, on the same clock and roster, and that
 * the preview wrote nothing.
 */
import { describe, expect, test } from 'bun:test';
import type { Task, WorkBlock } from '../../../contract/index.ts';
import { named, rig, stageOf } from '../../support/work-plan-rig.ts';

const DUE = '2026-10-30T10:00:30.000Z';
const AHEAD = '2026-12-01T00:00:00.000Z';

/** A small deterministic generator: the same seed is the same board. */
const generator = (seed: number) => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  return {
    int: (below: number): number => Math.floor(next() * below),
    chance: (p: number): boolean => next() < p,
  };
};

const STAGES: readonly Partial<WorkBlock>[] = [
  {},
  {},
  { stage: 'spec' },
  { stage: 'stalled', resumeTo: 'work' },
  { stage: 'stalled', resumeTo: 'work' },
  { stage: 'built' },
];

const board = (seed: number) => {
  const random = generator(seed);
  const count = 2 + random.int(5);
  const ferrets = ['a', 'b', 'c'];
  const live = new Set(ferrets.filter(() => random.chance(0.6)));
  const tasks: Task[] = [];
  for (let each = 1; each <= count; each += 1) {
    const stage = STAGES[random.int(STAGES.length)] as Partial<WorkBlock>;
    const work: Partial<WorkBlock> = {
      ...stage,
      ...(random.chance(0.3) ? { deadline: random.chance(0.7) ? DUE : AHEAD } : {}),
      ...(random.chance(0.25) ? { emergency: true } : {}),
    };
    const parent = each > 1 && random.chance(0.35) ? { id: `F${1 + random.int(each - 1)}` } : null;
    const assignee = random.chance(0.4) ? ferrets[random.int(ferrets.length)] : null;
    tasks.push(named(`F${each}`, work, { parent, assignee } as Partial<Task>));
  }
  const roles = new Map<string, number>();
  for (const task of tasks) if (random.chance(0.25)) roles.set(task.id, 1 + random.int(3));
  const maxRunning = 1 + random.int(3);
  const spend = random.chance(0.3);
  return {
    tasks,
    live,
    roles,
    spend,
    work: {
      capacity: {
        defaultProject: { maxRunning },
        machine: spend ? { maxRunning: 4, usdPerDay: 1 } : { maxRunning: 4 },
      },
    },
  };
};

const build = (seed: number) => {
  const world = board(seed);
  const r = rig(
    world.tasks,
    world.work,
    world.spend ? { spent: async () => Promise.reject(new Error('Usage is off')) } : {},
  );
  for (const ferret of world.live) r.set.live.add(ferret);
  for (const [task, count] of world.roles) r.set.roles.set(task, count);
  return r;
};

describe('a preview is a tick that writes nothing', () => {
  test('on 300 random small boards the preview equals the report of a tick run on a copy, and writes nothing', async () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const previewing = build(seed);
      const ticking = build(seed);
      const before = [...previewing.tasks.values()];
      const preview = await previewing.planner.preview();
      const tick = await ticking.planner.tick();
      expect(preview, `seed ${seed}`).toEqual(tick);
      expect(previewing.writes, `seed ${seed}`).toEqual([]);
      expect([...previewing.tasks.values()], `seed ${seed}`).toEqual(before);
      expect(previewing.changed, `seed ${seed}`).toEqual([]);
    }
  });

  test('r12 3: the preview projects the sweep’s fails into the plan, so an emergency under a failed parent preempts nothing', async () => {
    const r = rig(
      [
        named('F1', { stage: 'spec', deadline: DUE, emergency: true }),
        named('F2', {}, { parent: { id: 'F1' } as never }),
        named('F3', {}, { assignee: 'a' }),
      ],
      { capacity: { defaultProject: { maxRunning: 1 } } },
    );
    r.set.live.add('a');
    const preview = await r.planner.preview();
    expect(preview.plan?.preempt).toEqual([]);
    expect(preview.stalled).toEqual(['F2']);
    expect(stageOf(r, 'F1')).toBe('spec');
  });

  test('a preview before a sweep that cannot read the deadlines still plans, and says what it could not read', async () => {
    const r = rig([named('F1')], {}, { candidates: async () => Promise.reject(new Error('rows unavailable')) });
    const preview = await r.planner.preview();
    expect(preview.problem).toContain('rows unavailable');
    expect(preview.plan?.assign).toEqual([{ card: 'F1', to: 'helper' }]);
  });

  test('r12 4: a stalled task that must stay stalled under unknown spend reserves no slot and names no victim', async () => {
    const r = rig(
      [
        named('F1', { stage: 'stalled', resumeTo: 'work', emergency: true }),
        named('F2', {}, { assignee: 'a' }),
        named('F3'),
      ],
      { capacity: { machine: { maxRunning: 2, usdPerDay: 1 } } },
      { spent: async () => Promise.reject(new Error('Usage is off')) },
    );
    r.set.live.add('a');
    const report = await r.planner.preview();
    expect(report.kept).toEqual(['F1']);
    expect(report.plan?.preempt).toEqual([]);
    // the kept stall holds no slot: F2 holds one of two, so F3 starts in the other
    expect(report.plan?.assign).toEqual([{ card: 'F3', to: 'helper' }]);
    expect(await r.planner.tick()).toEqual(report);
  });
});
