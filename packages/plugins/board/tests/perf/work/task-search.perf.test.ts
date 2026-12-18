import { systemClock } from '@ferretry/kernel/host';
import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { Glob } from 'bun';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INSERT_TASK_SQL } from '../../../daemon/adapters/store/board-db-sql.ts';
import { cardParams, cardRow } from '../../../daemon/adapters/store/card-rows.ts';
import { deadlineIn } from '@ferretry/std';
import { TaskSearch, taskSearchPlans } from '../../../daemon/adapters/store/task-search.ts';
import { boardDbRig, type BoardDbRig } from '../../support/board-db-rig.ts';
import { boardTask } from '../../support/board.ts';

/**
 * THE TASK SEARCH BENCH (Work wiring E22): 5,000 tasks in the REAL `board.sqlite` on its REAL
 * worker thread, searched through the REAL `TaskSearch`. The gate is a p99 of 50 ms per query, and every plan names the
 * full-text index and scans no table.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/plugins/board/tests/perf/work/task-search.perf.test.ts
 */
const TASKS = 5_000;
const P99_MS = 50;
/** A loaded runner reports the p99 it measured: bun's own 5 s per-test default would end a test before its 230 timed queries do. */
setDefaultTimeout(120_000);
const CALLS = 200;
const WARMUP = 30;
const WORDS = Array.from({ length: 400 }, (_, n) => `word${n}`);
const KINDS = ['B', 'F', 'I', 'C'] as const;

let home = '';
let rig: BoardDbRig;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-board-search-'));
  rig = await boardDbRig(home);
  const opened = await rig.db.read('SELECT count(*) AS n FROM tasks');
  if (!opened.ok) throw new Error('the board file did not open');
  let path = '';
  for await (const found of new Glob('**/board.sqlite').scan({ cwd: home, absolute: true })) path = found;
  await rig.dispose();
  const db = new Database(path);
  db.run('PRAGMA busy_timeout = 30000');
  db.transaction(() => {
    for (let n = 1; n <= TASKS; n += 1) {
      const pick = (offset: number): string => WORDS[(n * 7 + offset * 13) % WORDS.length] as string;
      const task = boardTask({
        id: `${KINDS[n % 4] as string}${n}` as never,
        title: `Task ${pick(0)} ${pick(1)} number${n}`,
        summary: `summary ${pick(2)}`,
        brief: `the brief ${pick(3)} ${pick(4)} and more words to make a real body `.repeat(8),
      });
      db.run(INSERT_TASK_SQL, cardParams(cardRow(task, n % 3 === 0 ? 'closed' : 'active', () => true)) as never);
    }
  })();
  db.close();
  rig = await boardDbRig(home);
}, 600_000);
afterAll(async () => await rig.dispose());

/** A vault that knows no secret: the job masks with it, and a search reads its (constant) saved-secrets version. */
const vault = {
  read: async <T>(use: (scope: never) => Promise<T>): Promise<T> =>
    await use({
      text: (text: string) => text,
      textAsync: async (text: string) => text,
    } as never),
  version: async () => 'v0:',
};

const p99Of = (samples: readonly number[]): number =>
  [...samples].sort((a, b) => a - b)[Math.min(samples.length - 1, Math.floor(samples.length * 0.99))] as number;

describe('the task search at 5,000 tasks', () => {
  test('answers a word, two words, a prefix and filtered searches at p99 <= 50 ms', async () => {
    const search = new TaskSearch(rig.db, { clock: systemClock(), mask: vault as never });
    // The index is made before a search is timed: the job masks and writes in the background, a search never waits for it.
    search.kick();
    await search.settled();
    const queries = [
      { q: 'word12' },
      { q: 'word12 word33' },
      { q: 'numb' },
      { q: 'brief word5', state: 'open' as const },
      { q: 'summary', closedSince: '2000-01-01T00:00:00.000Z' },
    ];
    const samples: number[] = [];
    for (let n = 0; n < WARMUP + CALLS; n += 1) {
      const started = performance.now();
      // The answer's own cost: the window of candidates WITH their rows and indexed text, as the search reads them.
      await search.find({
        state: 'all',
        limit: 300,
        deadline: deadlineIn(400),
        ...(queries[n % queries.length] as { q: string }),
      });
      if (n >= WARMUP) samples.push(performance.now() - started);
    }
    const p99 = p99Of(samples);
    console.log(`GATE task search p99: ${p99.toFixed(2)} ms (limit ${String(P99_MS)})`);
    expect(p99).toBeLessThanOrEqual(P99_MS);
  });

  test('plans every statement through the full-text index, never a scan of the tasks', async () => {
    for (const request of [
      {},
      { state: 'open' as const },
      { project: 'p' },
      { closedSince: 'x' },
      { named: 'F1' },
      { topic: 'lead/A7' },
    ]) {
      const sql = taskSearchPlans(
        { q: 'word1', state: 'all', limit: 5, deadline: deadlineIn(400), ...request },
        '"word1"*',
      );
      for (const statement of [sql.page, ...(sql.named === undefined ? [] : [sql.named])]) {
        const answered = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${statement.sql}`, statement.params);
        const text = answered.ok ? answered.value.map(row => row.detail).join('\n') : '';
        expect(text).toContain('VIRTUAL TABLE INDEX');
        expect(text).not.toMatch(/SCAN tasks\b(?!_)/u);
      }
    }
  });
});
