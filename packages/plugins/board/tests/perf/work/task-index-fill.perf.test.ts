import { systemClock } from '@ferretry/kernel/host';
import { afterAll, describe, expect, test } from 'bun:test';
import { deadlineIn } from '@ferretry/std';
import { TaskSearch } from '../../../daemon/adapters/store/task-search.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

/**
 * THE TASK INDEX FILL BENCH (Work wiring E22): a board of an earlier version holds thousands of tasks with long briefs and no index.
 * The index is filled by a BACKGROUND JOB in batches bounded by WORK (128 KiB of text or 200 tasks, whichever comes first: the index's
 * cost follows the text and its DISTINCT words, never the number of tasks); a search never runs or waits for it, and an ordinary
 * point read taken while it runs waits for one bounded batch at most.
 *
 * The briefs are VARIED text (a repeated phrase hides what a long brief costs: FTS5 works on distinct tokens), in two boards: 5,000
 * tasks of 5.8 KB, and 600 tasks of 23 KB with 20 of the contract's longest (64 KB).
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/plugins/board/tests/perf/work/task-index-fill.perf.test.ts
 */
/** A vault that knows no secret: the job masks with it, and a search reads its (constant) saved-secrets version. */
const vault = {
  read: async <T>(use: (scope: never) => Promise<T>): Promise<T> =>
    await use({
      text: (text: string) => text,
      textAsync: async (text: string) => text,
    } as never),
  version: async () => 'v0:',
};
/** The budget of an ordinary indexed point read. */
const POINT_READ_MS = 75;

let rig: BoardDbRig | undefined;
afterAll(async () => await rig?.dispose());

/** `words` distinct words, in an order no repeat of a phrase gives. */
const varied = (words: number, seed: number): string =>
  Array.from({ length: words }, (_, k) => `w${(((k + seed) * 7919) % 100003).toString(36)}`).join(' ');

const bench = async (
  label: string,
  shapes: readonly { readonly tasks: number; readonly words: number }[],
): Promise<void> => {
  rig = await boardDbRig(undefined, { realTime: true });
  const total = shapes.reduce((sum, shape) => sum + shape.tasks, 0);
  // Tasks stored with no index (the insert trigger is dropped so the seed is quick) and no marker: a file made before the index.
  const statements: { sql: string; params?: readonly unknown[] }[] = [
    { sql: 'DROP TRIGGER tasks_fts_in' },
    { sql: 'DELETE FROM tasks_fts_state' },
  ];
  let first = 1;
  for (const shape of shapes) {
    statements.push({
      sql: `WITH RECURSIVE n(i) AS (SELECT ${String(first)} UNION ALL SELECT i + 1 FROM n WHERE i < ${String(first + shape.tasks - 1)})
              INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, title, summary, created_at, updated_at, version, body)
              SELECT 'F' || i, printf('F%09d', i), 'p', 'active', 'implement', 0, 'public', 'lead', NULL, 'lead', NULL, 0, 'Task ' || i, '', 'a', 'a', 1,
                     json_object('brief', ? || i) FROM n`,
      params: [varied(shape.words, first)],
    });
    first += shape.tasks;
  }
  const seeded = await rig.db.mutate({
    request: { caller: 'bench', requestId: 'seed-large', digest: 'd', result: 'null' },
    statements,
  });
  expect(seeded.ok).toBe(true);
  const warnings: string[] = [];
  const search = new TaskSearch(rig.db, {
    clock: systemClock(),
    mask: vault as never,
    warn: message => void warnings.push(message),
  });
  const request = (q: string) => ({ q, state: 'all' as const, limit: 20, deadline: deadlineIn(5_000) });
  // The last task: its number is no prefix of another's, so it is the one answer.
  const last = `Task ${String(total)}`;
  const began = performance.now();
  expect(await search.find(request(last))).toEqual({ rows: [], more: false, partial: true, building: true });
  expect(performance.now() - began).toBeLessThan(POINT_READ_MS);
  const latencies: number[] = [];
  let running = true;
  const database = rig.db;
  const polling = (async () => {
    while (running) {
      const at = performance.now();
      const read = await database.page('SELECT id, title FROM tasks WHERE id = ? LIMIT 1', ['F25'], {
        deadlineMs: 2_000,
      });
      latencies.push(performance.now() - at);
      expect(read.ok).toBe(true);
      await new Promise(resolve => setTimeout(resolve, 1));
    }
  })();
  const during = await search.find(request(last));
  await search.settled();
  running = false;
  await polling;
  console.log(
    `GATE task index fill (${label}): ${String(total)} tasks, ${String(latencies.length)} point reads, slowest ${Math.max(...latencies).toFixed(1)} ms (limit ${String(POINT_READ_MS)})`,
  );
  expect(warnings).toEqual([]);
  expect(during.partial).toBe(true);
  // The fill ran as short transactions that reads got in between, not as one.
  expect(latencies.length).toBeGreaterThan(10);
  expect(Math.max(...latencies)).toBeLessThanOrEqual(POINT_READ_MS);
  const done = await search.find(request(last));
  expect(done.rows.map(row => row.id)).toEqual([`F${String(total)}`]);
  expect(done.partial).toBe(false);
};

describe('the task index fill, bounded by work', () => {
  test('5,000 tasks with 5.8 KB varied briefs: a point read answers within its budget and a search answers at once', async () => {
    await bench('5.8 KB', [{ tasks: 5_000, words: 900 }]);
  }, 300_000);

  test('600 tasks with 23 KB varied briefs and 20 with 64 KB: the same', async () => {
    await bench('23 KB + 64 KB', [
      { tasks: 600, words: 3_500 },
      { tasks: 20, words: 10_000 },
    ]);
  }, 300_000);
});
