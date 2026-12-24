import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { CONFIG, rig } from '../support/rounds-rig.ts';

const REQUEST = { folder: '/work/lead', runtimes: CONFIG.runtimes, repo: CONFIG.repo, branch: CONFIG.branch };

describe('starting rounds right after the daemon started', () => {
  test('while the ferrets are still loading the lead is not known: the start is told to try again, and nothing is started', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    r.fakes.leads.delete('fy-lead');
    r.fakes.rosterComplete = false;
    const kicks: string[] = [];
    let refusal: unknown;
    try {
      await r.service(kicks).start({ kind: 'ferret', ferret: 'fy-lead' }, 'start-loading', 'F12', REQUEST as never);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(ApiError);
    expect((refusal as ApiError).status).toBe(503);
    expect((refusal as ApiError).message).toContain('still loading');
    expect(kicks).toEqual([]);
    expect(await r.runs.active()).toEqual([]);
    // once the roster is complete the same lead is really gone: that is a refusal of its own, not "try again"
    r.fakes.rosterComplete = true;
    let gone: unknown;
    try {
      await r.service(kicks).start({ kind: 'ferret', ferret: 'fy-lead' }, 'start-gone', 'F12', REQUEST as never);
    } catch (error) {
      gone = error;
    }
    expect((gone as ApiError).status).toBe(422);
    expect((gone as ApiError).message).toContain('does not exist');
  });
});
