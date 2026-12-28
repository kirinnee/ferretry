import { describe, expect, test } from 'bun:test';
import { CONFIG, rig } from '../support/rounds-rig.ts';

const insert = (
  db: { exec: (sql: string, params: unknown[]) => unknown },
  task: string,
  state: string,
  endedAt: number | null,
) =>
  db.exec(
    'INSERT INTO round_runs (task, project, lead, state, reason, config, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [
      task,
      'unfiled',
      'fy-lead',
      state,
      state === 'tripped' ? 'the round cap' : null,
      JSON.stringify(CONFIG),
      1,
      endedAt,
    ],
  );

describe('the stopped loops the owner may still be asked about', () => {
  test('only runs the breaker stopped, the one that ended last first, and a caller may bound the list', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    await insert(r.w.db, 'F31', 'tripped', 100);
    await insert(r.w.db, 'F32', 'tripped', 300);
    await insert(r.w.db, 'F33', 'tripped', 200);
    await insert(r.w.db, 'F34', 'active', null);
    await insert(r.w.db, 'F35', 'completed', 400);
    expect((await r.runs.tripped()).map(run => run.task)).toEqual(['F32', 'F33', 'F31']);
    expect((await r.runs.tripped(2)).map(run => run.task)).toEqual(['F32', 'F33']);
    expect((await r.runs.tripped()).every(run => run.state === 'tripped')).toBe(true);
  });

  test('a machine with no stopped loop has no list to ask about', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    expect(await r.runs.tripped()).toEqual([]);
  });
});
