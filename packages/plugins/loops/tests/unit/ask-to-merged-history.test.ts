/**
 * THE LANE REPLAY AGAINST THE BOARD'S OWN WRITERS. Sequences of real writes (a ferret's quick start, assign and unassign, every stage
 * move, a drop) go through Board's own Work and task services, and after EVERY write that went through the lane the replay gives
 * is the lane Board stores, the stretches add up to the task's age, and the holder the section draws is the one Board holds.
 */
import { describe, expect, test } from 'bun:test';
import type { Task, TaskEvent } from '@ferretry/plugin-board/contract';
import { boardTask } from '../../../board/tests/support/board.ts';
import { workWorld } from '../../../board/tests/support/work.ts';
import { type Facts, buildView, endOf } from '../../app/features/ask-to-merged/model.ts';
import { assignedSpans, replayLanes } from '../../app/features/ask-to-merged/lanes.ts';

const T0 = Date.parse('2026-12-20T09:00:00Z');
const ID = 'F1' as never;
const H = 3_600_000;
const owner = { kind: 'owner' } as const;

const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const STAGES = ['parked', 'work', 'work', 'stalled', 'discovery', 'spec', 'built', 'done'] as const;

/** One world, one task, a clock the test moves (a step may leave it where it is: equal instants). */
const boardRun = () => {
  const world = workWorld([boardTask({ id: 'F1', owner: 'lead' })]);
  let now = T0;
  (world.ports.clock as { now: () => string }).now = () => new Date(now).toISOString();
  const stored = (): Task => world.store.cards.get(ID) as Task;
  return { world, tick: (ms: number) => (now += ms), now: () => now, stored };
};

describe('the replay against what the Board stores', () => {
  test('at every step the replayed lane is the lane the Board stores, and the parts add up', async () => {
    const written = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const next = seeded(seed);
      const pick = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)] as T;
      const run = boardRun();
      for (let step = 0; step < 24; step++) {
        run.tick(next() < 0.3 ? 0 : Math.floor(next() * 4 * 3_600_000));
        const before = run.stored().history.length;
        const kind = Math.floor(next() * 10);
        try {
          if (kind < 2) await run.world.work.quickStart(ID, { kind: 'ferret', ferret: pick(['mara', 'kit']) });
          else if (kind < 5)
            await run.world.board.act(ID, { action: 'assign', assignee: pick(['mara', 'kit', null]) } as never, owner);
          else if (kind < 9) await run.world.work.move(ID, { stage: pick(STAGES), reason: 'seeded' } as never, owner);
          else if (next() < 0.3) await run.world.board.act(ID, { action: 'drop', reason: 'seeded' } as never, owner);
        } catch {
          // A refusal writes nothing: the Board's own rules decided it.
        }
        const task = run.stored();
        for (const event of task.history.slice(before)) written.add(event.type);
        const events: readonly TaskEvent[] = task.history;
        const end = run.now() + 1;
        const lane = (await run.world.board.card(ID)).card.lane;
        const replay = replayLanes(events, { start: T0, end });
        expect(replay.at(-1)?.lane, `seed ${String(seed)} step ${String(step)}`).toBe(lane);
        expect(replay.reduce((sum, part) => sum + (part.to - part.from), 0)).toBe(end - T0);
        const open = assignedSpans(events, task.assignee).find(span => span.to === null);
        expect(open?.ferret ?? null, `seed ${String(seed)} step ${String(step)}`).toBe(task.assignee);
        if (step % 6 === 5) {
          const facts: Facts = {
            now: end,
            createdAt: T0,
            laneId: lane,
            assignee: task.assignee,
            history: { state: 'ok', value: { events, complete: true } },
            ferrets: { state: 'ok', value: [] },
            prs: [],
            ci: { state: 'ok', value: [] },
            rounds: { state: 'ok', value: [] },
            asks: { state: 'ok', value: [] },
            older: [],
          };
          const view = buildView(facts);
          expect(view.rows.reduce((sum, row) => sum + row.ms, 0)).toBe(endOf(facts).end - T0);
          expect(view.rows.map(row => row.key)).not.toContain('unknown');
          expect(view.rows.reduce((sum, row) => sum + row.share, 0)).toBe(view.rows.length === 0 ? 0 : 100);
        }
      }
    }
    // The property is not vacuous: the writers really made each of these.
    for (const type of ['staged', 'assigned', 'dropped']) expect([...written]).toContain(type);
  });

  test('a ferret that started on the task holds it with no assigned event; a drop ends the task in Done', async () => {
    const run = boardRun();
    run.tick(3_600_000);
    await run.world.work.quickStart(ID, { kind: 'ferret', ferret: 'mara' });
    run.tick(3_600_000);
    await run.world.board.act(ID, { action: 'drop', reason: 'no' } as never, owner);
    run.tick(3_600_000);
    const events = run.stored().history;
    expect(events.map(event => event.type)).toEqual(['created', 'staged', 'dropped']);
    expect(assignedSpans(events, 'mara')).toEqual([{ ferret: 'mara', from: T0 + 3_600_000, to: null }]);
    const end = run.now();
    expect(replayLanes(events, { start: T0, end }).map(part => [part.lane, part.to - part.from])).toEqual([
      ['new', 3_600_000],
      ['doing', 3_600_000],
      ['done', 3_600_000],
    ]);
    const facts = {
      now: end,
      createdAt: T0,
      history: { state: 'ok', value: { events, complete: true } },
      prs: [],
    } as const;
    expect(endOf(facts)).toEqual({ end: T0 + 7_200_000, kind: 'dropped' });
  });
  test('the events that carry no lane leave the lane where it was (the rest of the kinds are listed in lanes.ts)', async () => {
    const run = boardRun();
    run.tick(H);
    await run.world.work.quickStart(ID, { kind: 'ferret', ferret: 'mara' });
    for (const action of [
      { action: 'note', text: 'hello' },
      { action: 'clarify', text: 'more', source: 'owner' },
      { action: 'link', branch: 'feat/x' },
    ]) {
      run.tick(H);
      const before = run.stored().history.length;
      await run.world.board.act(ID, action as never, owner);
      const events = run.stored().history;
      expect(events.length).toBe(before + 1);
      const replay = replayLanes(events, { start: T0, end: run.now() });
      expect(replay.map(part => part.lane)).toEqual(['new', 'doing']);
    }
  });
});
