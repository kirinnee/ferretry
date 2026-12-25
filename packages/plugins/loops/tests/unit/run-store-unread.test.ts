import { describe, expect, test } from 'bun:test';
import { RunStore } from '../../daemon/lib/rounds/run-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { CONFIG, rig } from '../support/rounds-rig.ts';

/** What a newer program may write: a key this one does not know. */
const NEWER = JSON.stringify({ ...CONFIG, loop: 'another' });

describe('a run a newer program wrote', () => {
  const world = async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    const insert = async (task: string, state: string, endedAt: number | null, config = JSON.stringify(CONFIG)) =>
      await r.w.db.exec(
        'INSERT INTO round_runs (task, project, lead, state, reason, config, started_at, ended_at) VALUES (?, ?, ?, ?, NULL, ?, 1, ?)',
        [task, 'unfiled', 'fy-lead', state, config, endedAt],
      );
    const unread: { readonly task: string }[] = [];
    const runs = new RunStore(new LoopsStore(r.w.db), r.w.db, run => void unread.push(run));
    return { insert, runs, unread };
  };

  test('it stands alone: every other run is still read, active, ended and stopped, and it is told once', async () => {
    const { insert, runs, unread } = await world();
    await insert('F41', 'active', null, NEWER);
    await insert('F42', 'active', null);
    await insert('F43', 'tripped', 200, NEWER);
    await insert('F44', 'tripped', 300);
    await insert('F45', 'active', null, 'not even json');

    for (const _look of [1, 2]) {
      expect((await runs.active()).map(run => run.task)).toEqual(['F42']);
      expect((await runs.tripped()).map(run => run.task)).toEqual(['F44']);
      expect((await runs.endedSince(100)).map(run => run.task)).toEqual(['F44']);
    }
    expect(unread.map(run => run.task).toSorted()).toEqual(['F41', 'F43', 'F45']);
  });

  test('it keeps its row, so the newer program finds it as it was; asked for by name it is refused, not guessed', async () => {
    const { insert, runs } = await world();
    await insert('F41', 'active', null, NEWER);
    await runs.active();
    await expect(runs.get('F41')).rejects.toThrow();
    // Its lead still leads: the look at ended runs must not take it for a leftover.
    expect(await runs.activeLeads()).toEqual([{ lead: 'fy-lead' }]);
    // A start does not take its place either: the row is still active.
    const start = { task: 'F41', project: 'unfiled', lead: 'fy-lead', config: CONFIG, at: 5 };
    expect(await runs.start('ferret:fy-lead', 'again', start)).toBe(false);
  });
});
