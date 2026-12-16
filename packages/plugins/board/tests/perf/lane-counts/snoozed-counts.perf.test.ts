import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SNOOZED_LANES_SQL } from '../../../daemon/adapters/store/snoozed-lanes.ts';
import { PROJECT } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

/**
 * SNOOZED COUNTS AT THE BOARD'S BOUND (Work lanes): the lane headers' Parked count reads `tasks_snoozed`, an index of only
 * the snoozed cards per project, so it costs the snoozes of ONE project, never the open set of the machine. The bound is
 * 5,000 open public cards (the board's design size) with real 1.5 KB bodies, in two shapes: spread over 20 projects, and
 * all in ONE project (a snooze on one card in five, so the read must skip the four it has no use for). Each statement
 * answers within 50 ms at p99 (`tests/perf/scale/RESULTS.md`: GET p99 <= 50 ms) and one counts read over every project
 * (two statements per project) within twice that; before the index the same read walked the whole open set per project
 * (43 ms each, 836 ms for 20 projects). Its plan is a COVERING INDEX with no scan and no temp B-tree.
 */

const BOUND = 5_000;
const PROJECTS = 20;
const LANES = ['plan', 'todo', 'implement', 'review', 'test', 'merged', 'released', 'closed'] as const;
const SAMPLES = 40;
const P99_MS = 50;
/** One counts read is two statements per project, 40 round trips to the worker for 20 projects. */
const WHOLE_P99_MS = 100;
const NOW = Date.parse('2026-12-16T00:00:00.000Z');
const AT = '2026-12-01T00:00:00.000Z';
const FILLER = 'x'.repeat(1_500);

const find = (dir: string): string | undefined => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inside = find(path);
      if (inside !== undefined) return inside;
    } else if (entry.name === 'board.sqlite') return path;
  }
  return undefined;
};

const projectOf = (index: number): string => (index === 0 ? PROJECT : `${PROJECT}-${index}`);

/** What a card of the seed is: a snooze that holds, one that ended, none, or a Work task that carries one. */
type Shape = 'snoozed' | 'woken' | 'plain' | 'work';

const bodyOf = (lane: string, shape: Shape): string =>
  JSON.stringify({
    note: FILLER,
    ...(shape === 'plain'
      ? {}
      : {
          snoozed: { laneId: lane, until: shape === 'woken' ? '2026-12-01T00:00:00.000Z' : '2099-01-01T00:00:00.000Z' },
        }),
    ...(shape === 'work' ? { work: { kind: 'make', stage: 'work' } } : {}),
  });

const seed = (
  file: string,
  cards: number,
  projects: number,
  shapeOf: (n: number) => Shape,
): Record<string, Record<string, number>> => {
  const expected: Record<string, Record<string, number>> = {};
  const db = new Database(file);
  try {
    db.run('PRAGMA busy_timeout = 60000');
    const insert = db.prepare(
      `INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped,
         title, summary, created_at, updated_at, closed_at, archived_at, version, body)
       VALUES (?, ?, ?, ?, ?, 0, 'public', 'lead', NULL, 'lead', NULL, 0, 't', '', ?, ?, NULL, NULL, 1, ?)`,
    );
    db.transaction(() => {
      for (let n = 0; n < cards; n += 1) {
        const lane = LANES[n % LANES.length] ?? 'plan';
        const project = projectOf(n % projects);
        const shape = shapeOf(n);
        insert.run(
          `F${n + 1}`,
          `F${String(n + 1).padStart(9, '0')}`,
          project,
          lane === 'closed' ? 'closed' : 'active',
          lane,
          AT,
          AT,
          bodyOf(lane, shape),
        );
        // A closed lane's snooze and a Work task's are never parked by it; a woken one has ended.
        if (shape === 'snoozed' && lane !== 'closed') {
          const lanes = expected[project] ?? {};
          expected[project] = lanes;
          lanes[lane] = (lanes[lane] ?? 0) + 1;
        }
      }
    })();
  } finally {
    db.close();
  }
  return expected;
};

const p99Of = (times: number[]): number => {
  times.sort((a, b) => a - b);
  return times[Math.min(times.length - 1, Math.ceil(times.length * 0.99) - 1)] ?? Infinity;
};

let rig: BoardDbRig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

const open = async (): Promise<{ readonly rig: BoardDbRig; readonly file: string }> => {
  rig = await boardDbRig();
  const opened = await rig.db.read('SELECT 1 AS one', []);
  expect(opened.ok).toBe(true);
  const file = find(rig.home);
  if (file === undefined) throw new Error('board.sqlite was not created');
  return { rig, file };
};

const planOf = async (db: BoardDbRig['db']): Promise<string> => {
  const plan = await db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${SNOOZED_LANES_SQL}`, [PROJECT]);
  if (!plan.ok) throw new Error(JSON.stringify(plan.error));
  return plan.value.map(row => row.detail).join('\n');
};

describe('snoozed counts at the board bound', () => {
  test('5,000 open cards over 20 projects: each project answers within 50 ms at p99 and the whole counts read within 100 ms, from a covering index', async () => {
    // Arrange: a mix of snoozes that hold, snoozes that ended, plain cards and Work tasks, one closed lane among the lanes.
    const { rig: board, file } = await open();
    const shapes: Shape[] = ['snoozed', 'woken', 'plain', 'work', 'snoozed'];
    const expected = seed(file, BOUND, PROJECTS, n => shapes[n % shapes.length] ?? 'plain');
    await board.store.snoozedCounts(PROJECT, NOW); // warm the page cache and the statement

    // Act
    const each: number[] = [];
    const whole: number[] = [];
    let seen: Record<string, Record<string, number>> = {};
    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const started = performance.now();
      seen = {};
      for (let project = 0; project < PROJECTS; project += 1) {
        const one = performance.now();
        seen[projectOf(project)] = { ...(await board.store.snoozedCounts(projectOf(project) as never, NOW)) };
        each.push(performance.now() - one);
      }
      whole.push(performance.now() - started);
    }
    const plan = await planOf(board.db);

    // Assert
    expect(seen).toEqual(
      Object.fromEntries(Array.from({ length: PROJECTS }, (_, p) => [projectOf(p), expected[projectOf(p)] ?? {}])),
    );
    expect(p99Of(each)).toBeLessThanOrEqual(P99_MS);
    expect(p99Of(whole)).toBeLessThanOrEqual(WHOLE_P99_MS);
    expect(plan).toContain('COVERING INDEX tasks_snoozed');
    expect(plan).not.toContain('SCAN');
    expect(plan).not.toContain('TEMP B-TREE');
  }, 600_000);

  test('5,000 open cards in one project, one in five snoozed, answer within 50 ms at p99', async () => {
    // Arrange
    const { rig: board, file } = await open();
    const expected = seed(file, BOUND, 1, n => (n % 5 === 0 ? 'snoozed' : 'plain'));
    await board.store.snoozedCounts(PROJECT, NOW);

    // Act
    const times: number[] = [];
    let counts: Readonly<Record<string, number>> = {};
    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const started = performance.now();
      counts = await board.store.snoozedCounts(PROJECT, NOW);
      times.push(performance.now() - started);
    }

    // Assert
    expect(counts).toEqual(expected[PROJECT] ?? {});
    expect(p99Of(times)).toBeLessThanOrEqual(P99_MS);
  }, 600_000);
});
