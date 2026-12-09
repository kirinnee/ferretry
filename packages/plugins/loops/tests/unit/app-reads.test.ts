import { describe, expect, test } from 'bun:test';
import { LoopListAnswerSchema, RunRowSchema } from '../../contract/index.ts';
import { createLoopsApi } from '../../daemon/lib/api.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { ROUNDS, world } from '../support/world.ts';

/** The reads and the one stub the loops screens (L4) call, over the daemon half as it is wired. */

const DAY = Date.parse('2026-12-09T08:00:00.000Z'); // 00:00 PST
const run = (n: number, loop: string, startedAt: number, extra: Record<string, unknown> = {}) => ({
  run_id: `${loop}:r${String(n)}`,
  loop_id: loop,
  project: 'unfiled',
  trigger_key: `slot-${String(n)}`,
  round: 1,
  state: 'done',
  started_at: startedAt,
  ended_at: startedAt + 60_000,
  outcome: 'changed',
  usd: null as number | null,
  report: null as string | null,
  ...extra,
});

const plant = (db: { exec(sql: string, params?: readonly unknown[]): void }, row: ReturnType<typeof run>) =>
  db.exec(
    `INSERT INTO runs (run_id, loop_id, project, trigger_key, round, state, started_at, ended_at, outcome, usd, report)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.run_id,
      row.loop_id,
      row.project,
      row.trigger_key,
      row.round,
      row.state,
      row.started_at,
      row.ended_at,
      row.outcome,
      row.usd,
      row.report,
    ],
  );

describe('the list carries each loop’s summary in one answer', () => {
  test('today’s runs and spend since the viewer’s day start, the effective caps, and the last run', async () => {
    const w = await world({ loops: { rounds: ROUNDS, 'by-hand': { ...ROUNDS, title: 'By hand', enabled: false } } });
    plant(w.db, run(1, 'L1', DAY - 3_600_000, { usd: 9 })); // yesterday evening: not today
    plant(w.db, run(2, 'L1', DAY + 3_600_000, { usd: 0.5 }));
    plant(w.db, run(3, 'L1', DAY + 7_200_000, { usd: 0.7, outcome: 'blocked' }));
    const answer = await w.call('GET', '/v1/loops', undefined, { dayStart: '2026-12-09T08:00:00.000Z' });
    expect(answer.status).toBe(200);
    const parsed = LoopListAnswerSchema.parse(answer.json);
    expect(parsed.summaries.L1).toEqual({
      runsToday: 2,
      usdToday: 1.2,
      runsCap: 8,
      usdCap: 5,
      last: {
        state: 'done',
        outcome: 'blocked',
        reasonClass: null,
        endedAt: new Date(DAY + 7_200_000 + 60_000).toISOString() as never,
      },
    });
    // L2 has no run: nothing today, spend unknown (null, never zero), no last run
    expect(parsed.summaries.L2).toMatchObject({ runsToday: 0, usdToday: null, last: null });
    await w.host.stop();
  });

  test('spend with no cost reported is unknown, not zero', async () => {
    const w = await world();
    plant(w.db, run(1, 'L1', DAY + 1000));
    const parsed = LoopListAnswerSchema.parse((await w.call('GET', '/v1/loops')).json);
    expect(parsed.summaries.L1?.usdToday).toBeNull();
    await w.host.stop();
  });

  test('a day start that is not an instant is a 400', async () => {
    const w = await world();
    expect((await w.call('GET', '/v1/loops', undefined, { dayStart: 'yesterday' })).status).toBe(400);
    await w.host.stop();
  });

  test('the summary is one indexed statement (no table scan)', async () => {
    const w = await world();
    const plan = w.db.rows<{ detail: string }>(
      `EXPLAIN QUERY PLAN WITH ids(id) AS (VALUES (?),(?))
       SELECT ids.id,
         (SELECT COUNT(*) FROM runs r WHERE r.loop_id = ids.id AND r.started_at >= ?),
         (SELECT SUM(r.usd) FROM runs r WHERE r.loop_id = ids.id AND r.started_at >= ?),
         (SELECT json_array(r.state) FROM runs r WHERE r.loop_id = ids.id ORDER BY r.seq DESC LIMIT 1)
       FROM ids LIMIT ?`,
      ['L1', 'L2', 0, 0, 2],
    );
    const details = plan.map(row => row.detail).join('\n');
    expect(details).toContain('runs_loop_started');
    expect(details).toContain('runs_loop_seq');
    expect(details).not.toMatch(/SCAN r\b/u);
    await w.host.stop();
  });
});

describe('one run, report included', () => {
  test('reads the run by its id under its loop', async () => {
    const w = await world();
    plant(w.db, run(1, 'L1', DAY, { report: 'All green.' }));
    const answer = await w.call('GET', '/v1/loops/L1/runs/L1:r1');
    expect(answer.status).toBe(200);
    expect(RunRowSchema.parse(answer.json).report).toBe('All green.');
    await w.host.stop();
  });

  test('another loop’s run, a missing run and a malformed id are refused', async () => {
    const w = await world();
    plant(w.db, run(1, 'L1', DAY));
    expect((await w.call('GET', '/v1/loops/L2/runs/L1:r1')).status).toBe(404);
    expect((await w.call('GET', '/v1/loops/L1/runs/L1:r9')).status).toBe(404);
    expect((await w.call('GET', '/v1/loops/L1/runs/nope')).status).toBe(400);
    expect((await w.call('GET', '/v1/loops/nope/runs/L1:r1')).status).toBe(400);
    await w.host.stop();
  });
});

describe('Run now before the runner exists', () => {
  test('answers 501 and changes nothing', async () => {
    const w = await world();
    const answer = await w.call<{ error?: string }>('POST', '/v1/loops/L1/run');
    expect(answer.status).toBe(501);
    expect(JSON.stringify(answer.json)).toContain('the runner is not built yet');
    expect(w.db.rows('SELECT 1 FROM runs LIMIT 1')).toHaveLength(0);
    await w.host.stop();
  });

  test('a loop that does not exist is a 404, not a 501', async () => {
    const w = await world();
    expect((await w.call('POST', '/v1/loops/L99/run')).status).toBe(404);
    await w.host.stop();
  });
});

describe('the port reads one run', () => {
  test('`run` answers a run of its own loop, with its report, and nothing for another loop’s', async () => {
    const w = await world();
    plant(w.db, run(1, 'L1', DAY, { report: 'ok' }));
    const api = createLoopsApi(
      { list: async () => ({ rows: [], nextCursor: null }), show: async () => undefined },
      new LoopsStore(w.db),
      () => DAY,
    );
    expect((await api.run('L1', 'L1:r1'))?.report).toBe('ok');
    expect(await api.run('L2', 'L1:r1')).toBeUndefined();
    expect(await api.run('L1', 'L1:r9')).toBeUndefined();
    expect(await api.run('L1', 'bogus')).toBeUndefined();
    await w.host.stop();
  });
});
