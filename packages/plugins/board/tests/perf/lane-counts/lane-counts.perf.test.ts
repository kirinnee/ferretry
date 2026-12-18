import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { percentileOf } from '@ferretry/std/testing/gaps';
import { LANE_COUNTS_SQL } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { PROJECT } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

/**
 * LANE COUNTS AT SCALE (B6, found by the M1 work bench): the lane headers' counts must read an index alone, in lane order,
 * whatever the board's history. 100,000 live cards (1 in 20 dropped) and 1,000,000 archived rows beside them, in one
 * project: `laneCounts` answers within 50 ms at p99, and its plan names a COVERING INDEX with no row fetch and no temp
 * B-tree. The kernel's worker deadline is 2 s; the count was 1.2 s at 100k live and 1.8 s with the archive beside it.
 */

const LIVE = 100_000;
const ARCHIVED = 1_000_000;
const LANES = ['plan', 'todo', 'implement', 'review', 'test', 'merged', 'released', 'closed'] as const;
/** A p99 needs 101 samples before it ignores one slow one (at 100 or fewer it is the max). */
const SAMPLES = 101;
const P99_MS = 50;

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

/** What the seed leaves counted: each lane's live cards, the dropped ones (every 20th) left out. */
const expected = (): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (let n = 0; n < LIVE; n += 1) {
    const lane = LANES[n % LANES.length] ?? 'plan';
    if (n % 20 !== 0) counts[lane] = (counts[lane] ?? 0) + 1;
  }
  return counts;
};

const seed = (file: string): void => {
  const db = new Database(file);
  try {
    db.run('PRAGMA busy_timeout = 60000');
    const insert = db.prepare(
      `INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped,
         title, summary, created_at, updated_at, closed_at, archived_at, version, body)
       VALUES (?, ?, ?, 'active', ?, 0, 'public', 'lead', NULL, 'lead', NULL, ?, 't', '', ?, ?, NULL, ?, 1, '{}')`,
    );
    const at = '2026-12-01T00:00:00.000Z';
    db.transaction(() => {
      for (let n = 0; n < LIVE + ARCHIVED; n += 1) {
        const archived = n >= LIVE;
        insert.run(
          `F${n + 1}`,
          `F${String(n + 1).padStart(9, '0')}`,
          PROJECT,
          LANES[n % LANES.length] ?? 'plan',
          !archived && n % 20 === 0 ? 1 : 0,
          at,
          at,
          archived ? at : null,
        );
      }
    })();
  } finally {
    db.close();
  }
};

let rig: BoardDbRig | undefined;
afterAll(async () => {
  await rig?.dispose();
});

describe('lane counts at scale', () => {
  test('answers within 50 ms at p99 from a covering index, 100k live cards and 1M archived beside them', async () => {
    // Arrange
    rig = await boardDbRig();
    const opened = await rig.db.read('SELECT 1 AS one', []);
    expect(opened.ok).toBe(true);
    const file = find(rig.home);
    if (file === undefined) throw new Error('board.sqlite was not created');
    seed(file);
    await rig.store.laneCounts(PROJECT); // warm the page cache and the statement

    // Act
    const times: number[] = [];
    let counts: Readonly<Record<string, number>> = {};
    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const started = performance.now();
      counts = await rig.store.laneCounts(PROJECT);
      times.push(performance.now() - started);
    }
    const plan = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${LANE_COUNTS_SQL}`, [PROJECT]);

    // Assert
    expect(counts).toEqual(expected());
    expect(times).toHaveLength(SAMPLES);
    const p99 = percentileOf(times, 0.99);
    expect(p99).toBeLessThanOrEqual(P99_MS);
    if (!plan.ok) throw new Error(JSON.stringify(plan.error));
    const text = plan.value.map(row => row.detail).join('\n');
    expect(text).toContain('COVERING INDEX');
    expect(text).not.toContain('TEMP B-TREE');
  }, 600_000);
});
