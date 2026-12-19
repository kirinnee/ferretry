/**
 * 3516 r12 GPT probe (read-only review; not part of the PR).
 * A job that fails once (a worker timeout under load) sets a 30 s back-off. A write that lands inside it calls kick() exactly as
 * wiring.ts `indexed()` does; the kick is dropped and nothing starts the job when the back-off ends. The first search after that
 * answers a DEFINITIVE empty for a task that exists: holistic blocker 1, re-opened by a failure instead of by a missing kick.
 */
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { deadlineIn, err, ok } from '@ferretry/std';
import { BOARD_DB_SCHEMA } from '../../../daemon/adapters/store/board-db-schema.ts';
import { INSERT_TASK_SQL } from '../../../daemon/adapters/store/board-db-sql.ts';
import { cardParams, cardRow } from '../../../daemon/adapters/store/card-rows.ts';
import { TaskSearch } from '../../../daemon/adapters/store/task-search.ts';
import { boardTask } from '../../support/board.ts';

let now = 1_000_000;
let failNext = false;
const db = new Database(':memory:');
for (const statement of BOARD_DB_SCHEMA) db.run(statement);
const warnings: string[] = [];
const search = new TaskSearch(
  {
    page: async (sql: string, params?: readonly unknown[]) => {
      if (failNext && sql.startsWith('SELECT value FROM tasks_fts_state')) {
        failNext = false;
        return err({ kind: 'timeout' } as never);
      }
      return ok(db.query(sql).all(...((params ?? []) as never[])) as never);
    },
    mutate: (async (m: { statements: { sql: string; params?: unknown[] }[] }) => {
      db.transaction(() => {
        for (const s of m.statements) db.run(s.sql, (s.params ?? []) as never);
      })();
      return ok({ replayed: false, result: 'null', version: 1, statements: [] } as never);
    }) as never,
  } as never,
  {
    clock: { nowMs: () => now, sleep: async () => await Bun.sleep(0) } as never,
    warn: message => warnings.push(message),
    mask: {
      read: async <T>(use: (scope: never) => Promise<T>) =>
        await use({ text: (t: string) => t, textAsync: async (t: string) => t } as never),
      version: async () => 'v0',
    } as never,
  },
);
const put = (id: string, title: string): void => {
  db.run(INSERT_TASK_SQL, cardParams(cardRow(boardTask({ id: id as never, title }), 'active', () => true)) as never);
};
const find = async (q: string) => await search.find({ q, state: 'all', limit: 20, deadline: deadlineIn(400) });

test('a write inside the back-off of a failed job is found by the next search (or the answer says partial)', async () => {
  put('F1', 'Marigold plan');
  search.kick();
  await search.settled();
  expect((await find('marigold')).rows.map(r => r.id)).toEqual(['F1']);
  // A write lands; its kick starts a job that meets one worker timeout.
  failNext = true;
  put('F2', 'Wombat plan');
  search.kick();
  await search.settled();
  console.log('warnings:', JSON.stringify(warnings));
  // One second later another write lands and kicks (wiring.ts indexed()): dropped by the back-off.
  now += 1_000;
  put('F3', 'Quokka plan');
  search.kick();
  await search.settled();
  // A minute passes with no search; nothing restarts the job.
  now += 60_000;
  await Bun.sleep(50);
  const dirty = db.query('SELECT count(*) AS n FROM tasks_fts_dirty').get() as { n: number };
  console.log('marks still waiting after 61 s:', dirty.n);
  const answer = await find('quokka');
  console.log(
    'first search after the back-off:',
    JSON.stringify({ ids: answer.rows.map(r => r.id), partial: answer.partial, building: answer.building ?? false }),
  );
  expect(answer.rows.length > 0 || answer.partial || answer.building === true).toBe(true);
});
