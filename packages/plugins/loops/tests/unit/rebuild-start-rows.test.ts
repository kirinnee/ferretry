import { describe, expect, it } from 'bun:test';
import { RebuildStart } from '../../daemon/lib/rebuild/start.ts';
import { REBUILD_CONFIG, rebuildRig } from '../support/rebuild-rig.ts';

describe('putting a task on the rebuild loop when the rows cannot be written', () => {
  it('should say what went wrong as it is, and look at nothing', async () => {
    const r = await rebuildRig();
    await r.w.db.exec('DELETE FROM round_runs');
    const kicks: string[] = [];
    const runs = Object.create(r.runs, {
      start: {
        value: async () => {
          throw new Error('the database is down');
        },
      },
    });
    const start = new RebuildStart({
      runs,
      board: r.fakes.board,
      ferrets: r.fakes.loopFerrets,
      limits: r.fakes.limits,
      commands: { reaches: () => true },
      nowMs: () => r.fakes.now,
      kick: () => kicks.push('kick'),
    });

    const refused = await start
      .start({ kind: 'ferret', ferret: 'fy-lead' }, 'a', 'F12', {
        folder: '/work/lead',
        runtimes: REBUILD_CONFIG.runtimes,
      })
      .catch((error: unknown) => error);

    expect(String(refused)).toContain('the database is down');
    expect(kicks).toEqual([]);
  });
});
