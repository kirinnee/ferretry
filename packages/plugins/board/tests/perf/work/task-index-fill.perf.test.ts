import { systemClock } from '@ferretry/kernel/host';
import { afterAll, describe, expect, test } from 'bun:test';
import { deadlineIn } from '@ferretry/std';
import { TaskSearch } from '../../../daemon/adapters/store/task-search.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

/**
 * THE TASK INDEX FILL BENCH (Work wiring E22): a board of an earlier version holds 5,000 tasks with long briefs (5.8 KB) and no index.
 * The index is filled by a BACKGROUND JOB in batches of 200; a search never runs or waits for it, and an ordinary point read taken
 * while it runs waits for one batch at most (the first design filled inside the first search, one transaction of the whole board, and
 * a point read behind it waited 350 ms and more).
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/plugins/board/tests/perf/work/task-index-fill.perf.test.ts
 */
const TASKS = 5_000;
/** The budget of an ordinary indexed point read. */
const POINT_READ_MS = 75;

let rig: BoardDbRig | undefined;
afterAll(async () => await rig?.dispose());

describe('the task index fill at 5,000 tasks with long briefs', () => {
  test('leaves a point read answering within its budget, and a search answering at once, while the index is filled', async () => {
    rig = await boardDbRig();
    const brief = 'lorem ipsum dolor sit amet '.repeat(215);
    // Tasks stored with no index (the insert trigger is dropped so the seed is quick) and no marker: a file made before the index.
    const seeded = await rig.db.mutate({
      request: { caller: 'bench', requestId: 'seed-large', digest: 'd', result: 'null' },
      statements: [
        { sql: 'DROP TRIGGER tasks_fts_in' },
        { sql: 'DELETE FROM tasks_fts_state' },
        {
          sql: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${String(TASKS)})
                INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, title, summary, created_at, updated_at, version, body)
                SELECT 'F' || i, printf('F%09d', i), 'p', 'active', 'implement', 0, 'public', 'lead', NULL, 'lead', NULL, 0, 'Task ' || i, '', 'a', 'a', 1,
                       json_object('brief', ? || i) FROM n`,
          params: [brief],
        },
      ],
    });
    expect(seeded.ok).toBe(true);
    const warnings: string[] = [];
    const search = new TaskSearch(rig.db, { clock: systemClock(), warn: message => void warnings.push(message) });
    const request = (q: string) => ({ q, state: 'all' as const, limit: 20, deadline: deadlineIn(5_000) });
    const began = performance.now();
    expect(await search.find(request('Task 4242'))).toEqual({ rows: [], more: false, partial: true, building: true });
    expect(performance.now() - began).toBeLessThan(POINT_READ_MS);
    const latencies: number[] = [];
    let running = true;
    const database = rig.db;
    const polling = (async () => {
      while (running) {
        const at = performance.now();
        const read = await database.page('SELECT id, title FROM tasks WHERE id = ? LIMIT 1', ['F2500'], {
          deadlineMs: 2_000,
        });
        latencies.push(performance.now() - at);
        expect(read.ok).toBe(true);
        await new Promise(resolve => setTimeout(resolve, 1));
      }
    })();
    const during = await search.find(request('Task 4242'));
    await search.settled();
    running = false;
    await polling;
    console.log(
      `GATE task index fill: ${String(latencies.length)} point reads, slowest ${Math.max(...latencies).toFixed(1)} ms (limit ${String(POINT_READ_MS)})`,
    );
    expect(warnings).toEqual([]);
    expect(during.partial).toBe(true);
    // The fill ran as short transactions that reads got in between, not as one.
    expect(latencies.length).toBeGreaterThan(10);
    expect(Math.max(...latencies)).toBeLessThanOrEqual(POINT_READ_MS);
    const done = await search.find(request('Task 4242'));
    expect(done.rows.map(row => row.id)).toEqual(['F4242']);
    expect(done.partial).toBe(false);
  }, 120_000);
});
