/**
 * The places of the "where the work lives" words that no other row reaches: the read that fails (it says nothing and never throws), the
 * wiring's own answer for `fy round show` (a run that did not pass says nothing), and the last form of the passed message when even
 * the shortest form with the placement words does not fit.
 */
import { describe, expect, spyOn, test } from 'bun:test';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { LEAD_MESSAGE_MAX, passWords } from '../../daemon/lib/rounds/lead-words.ts';
import { readPlacement } from '../../daemon/lib/rounds/placement.ts';
import { RunStore } from '../../daemon/lib/rounds/run-store.ts';
import { buildRounds } from '../../daemon/lib/rounds/wiring.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { world } from '../support/world.ts';

const SHA = '3c9d7e5a1b2f4096a8d7c6b5e4f3a2910b8c7d6e';
/** A plugin that is switched off. */
const OFF = { current: () => undefined };

describe('a read of where the work lives that cannot be made says nothing and never throws', () => {
  test('the run store that fails is no placement, not a failure of the pass', async () => {
    const placement = await readPlacement(
      {
        runs: {
          get: async () => {
            throw new Error('the run store cannot be read');
          },
        },
        board: { facts: async () => undefined },
        git: { head: async () => ({ ok: false as const, error: 'no git' }) },
      },
      'F12',
      SHA,
    );
    expect(placement).toBeUndefined();
  });
});

describe('the wiring answers where a PASSED run lives, and nothing for any other', () => {
  const wire = async () => {
    const w = await world();
    const store = new LoopsStore(w.db);
    const rounds = new RoundStore(store, w.db);
    return buildRounds({
      kernel: {
        log: { warn: () => undefined },
        clock: { nowMs: () => 1_000 },
        jobs: { add: () => undefined, kick: () => undefined },
        config: {},
        roots: {},
        spawn: () => undefined,
      } as never,
      watch: { show: async () => undefined } as never,
      db: w.db,
      store,
      rounds,
      reconciler: {} as never,
      tries: () => ({}) as never,
      needs: { ferrets: { rosterComplete: async () => true, get: async () => undefined } as never },
      uses: { board: OFF, asks: OFF, pulls: OFF, conversation: OFF, placement: OFF, runtimes: OFF, usage: OFF },
    });
  };
  const run = (state: string, branch: string | undefined) =>
    ({
      state,
      lead: 'fy-lead',
      config: { folder: '/work/lead', ...(branch === undefined ? {} : { branch }) },
    }) as never;

  test('no run, or a run that did not pass, says nothing; a passed run says its branch', async () => {
    const wiring = await wire();
    expect(await wiring.placed('F12', SHA)).toBeUndefined();
    const spy = spyOn(RunStore.prototype, 'get');
    try {
      spy.mockResolvedValue(run('active', 'cache-warmup-reader'));
      expect(await wiring.placed('F12', SHA)).toBeUndefined();
      spy.mockResolvedValue(run('passed', 'cache-warmup-reader'));
      expect(await wiring.placed('F12', SHA)).toBe('On branch cache-warmup-reader.');
    } finally {
      spy.mockRestore();
    }
  });

  test('a passed run of the REBUILD loop is never said to be on the branch of the lead: its commit is not there until the lead takes it', async () => {
    const wiring = await wire();
    const passed = {
      state: 'passed',
      lead: 'fy-lead',
      config: { folder: '/work/lead', branch: 'cache-warmup-reader', loop: 'rebuild' },
    } as never;
    const spy = spyOn(RunStore.prototype, 'get').mockResolvedValue(passed);
    try {
      expect(await wiring.placed('F12', SHA)).toBe(
        'Beside your branch, not on it, until you take it: `git cherry-pick 3c9d7e5a1b2f`.',
      );
    } finally {
      spy.mockRestore();
    }
  });

  test('a passed run of which nothing is known (the branch it was given is "main", the Board is off) says nothing', async () => {
    const wiring = await wire();
    const spy = spyOn(RunStore.prototype, 'get').mockResolvedValue(run('passed', 'main'));
    try {
      expect(await wiring.placed('F12', SHA)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the passed message when nothing with the placement words fits', () => {
  test('a task id so long that even the shortest form does not fit: the plain form, never a cut address; the lead guard cuts the rest', () => {
    const task = `F${'1'.repeat(150)}`;
    const text = passWords({
      task,
      sha: SHA,
      moved: false,
      reason: 'the approved spec changed',
      pr: null,
      prLinks: 0,
      notes: 3,
      placed: { branch: 'cache-warmup-reader', pushed: false, mainHas: false },
    });
    expect(text.length).toBeGreaterThan(LEAD_MESSAGE_MAX - (task.length + 2));
    expect(text).toContain(`fy round show ${task}`);
    expect(text).toContain('Merge only this commit');
    expect(text).not.toContain('Main does not have it yet.');
  });
});
