/**
 * The owner's items of the rounds never stand in the way of the rounds: a write that throws is one warning and the pass goes on, and the
 * same write is tried again at the next pass. One row for each place that says so.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { stuckRunItems } from '../../daemon/lib/items/stuck-run-items.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { Ledger } from '../../daemon/lib/rounds/ledger.ts';
import { RunStore } from '../../daemon/lib/rounds/run-store.ts';
import { buildRounds } from '../../daemon/lib/rounds/wiring.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { world } from '../support/world.ts';

type Call = readonly [what: string, detail: Record<string, string>];

/** An agenda that can be told to throw on one write; everything else is an empty agenda. */
const agendaOf = (throwOn: { raise?: boolean; close?: boolean }, open: readonly string[] = []) => {
  const calls = { raise: 0, close: 0 };
  return {
    calls,
    asks: {
      find: async (query: { keyPrefix?: string }) => ({
        rows: query.keyPrefix === undefined ? [] : open.map(id => ({ id, ref: id, state: 'open' })),
      }),
      show: async () => ({ raiseKey: 'loops.lead-ended:lead-1:1000:1' }),
      raise: async () => {
        calls.raise += 1;
        if (throwOn.raise === true) throw new Error('the agenda is not there');
        return {} as never;
      },
      close: async () => {
        calls.close += 1;
        if (throwOn.close === true) throw new Error('the agenda is not there');
        return {} as never;
      },
    },
  };
};
const warnsOf = () => {
  const warns: Call[] = [];
  return { warns, warn: (what: string, detail: Record<string, string>) => void warns.push([what, detail]) };
};

describe('a stuck-run item that cannot be written', () => {
  test('the raise throws: one warning, the pass goes on, and the next pass raises it', async () => {
    const { warns, warn } = warnsOf();
    const run = {
      task: 'F1',
      generation: 1,
      line: 'Waiting since 4:05 PM: the disk of this computer is nearly full.',
      ...{ kind: 'busy' as const, cause: 'disk' as const, lead: 'lead-1', from: 500 },
      sinceMs: 1000,
    };
    const found = { stuck: [run], recovered: [], active: new Set(['F1']) };
    const broken = agendaOf({ raise: true });
    await stuckRunItems({ asks: () => broken.asks as never, warn }).reconcile(found);
    expect(warns.map(each => each[0])).toEqual(['a stuck-run item could not be raised']);
    const fine = agendaOf({});
    await stuckRunItems({ asks: () => fine.asks as never, warn }).reconcile(found);
    expect(fine.calls.raise).toBe(1);
    expect(warns).toHaveLength(1);
  });
});

describe('the job of the rounds: the owner items never stand in the way', () => {
  afterEach(() => {
    // a spy on the run store is undone by each test that sets one
  });

  const wire = async (asks: () => never | undefined, board: () => unknown = () => undefined) => {
    const w = await world();
    const store = new LoopsStore(w.db);
    const rounds = new RoundStore(store, w.db);
    const warns: string[] = [];
    const jobs: { id: string; run: () => Promise<void> }[] = [];
    const kernel = {
      log: { warn: (what: string) => void warns.push(what) },
      clock: { nowMs: () => 1_000 },
      jobs: { add: (job: { id: string; run: () => Promise<void> }) => void jobs.push(job), kick: () => undefined },
      config: {},
      roots: {},
      spawn: () => undefined,
    };
    buildRounds({
      kernel: kernel as never,
      watch: { show: async () => undefined } as never,
      db: w.db,
      store,
      rounds,
      ferrets: { rosterComplete: async () => true, get: async () => undefined } as never,
      reconciler: {} as never,
      board: board as never,
      asks: asks as never,
      pulls: () => undefined,
      conversation: () => undefined,
      placement: () => undefined,
      runtimes: () => undefined,
      places: () => undefined,
    });
    const job = jobs[0];
    if (job === undefined) throw new Error('the rounds registered no job');
    return { warns, run: job.run, db: w.db };
  };
  const settle = async (until: () => boolean) => {
    for (let spent = 0; spent < 100 && !until(); spent += 1) await new Promise(resolve => setTimeout(resolve, 10));
  };

  test('an agenda that throws is one warning, however often it looks again', async () => {
    let looks = 0;
    const { warns, run } = await wire(() => {
      looks += 1;
      throw new Error('the agenda is not there');
    });
    await run();
    await settle(() => warns.length > 0);
    expect(warns).toEqual(['loops: what stands still in the rounds could not be said']);
    const before = looks;
    await run();
    await settle(() => looks > before);
    expect(looks).toBeGreaterThan(before);
    expect(warns).toHaveLength(1);
  });

  test('the Board hears at each look all that stands still; of what it could not read it says so', async () => {
    const said: [string, number, boolean][] = [];
    const say = async (kind: string, words: readonly unknown[], unread: (task: string) => boolean) =>
      void said.push([kind, words.length, unread('F1')]);
    const { run } = await wire(
      () => undefined,
      () => ({ say }),
    );
    await run();
    await settle(() => said.length >= 2);
    expect(said).toEqual([
      ['loop-result', 0, false],
      ['loop-stuck', 0, false],
    ]);
    const spy = spyOn(Ledger.prototype, 'pending').mockImplementation(() =>
      Promise.reject(new Error('it cannot be read')),
    );
    try {
      await run();
      await settle(() => said.length >= 4);
      expect(said[2]).toEqual(['loop-result', 0, true]);
    } finally {
      spy.mockRestore();
    }
  });

  test('a word that is refused holds back neither the next one nor the item about the disk', async () => {
    const said: string[] = [];
    let asked = 0;
    const { warns, run } = await wire(
      () => {
        asked += 1;
        return undefined;
      },
      () => ({
        say: async (kind: string) => {
          said.push(kind);
          throw new Error('its board is read-only');
        },
      }),
    );
    await run();
    await settle(() => asked > 0);
    expect(said).toEqual(['loop-result', 'loop-stuck']);
    expect(asked).toBeGreaterThan(0);
    expect(warns).toHaveLength(1);
  });

  test('a run a newer program wrote is told once in the log, however often the job looks', async () => {
    const { warns, run, db } = await wire(() => undefined);
    const config = { folder: '/w', runtimes: { builder: 'a', reviewers: ['b'] }, loop: 'another' };
    db.exec(
      "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at, ended_at) VALUES ('F9', 'unfiled', 'fy-lead', 'active', NULL, ?, 1, NULL)",
      [JSON.stringify(config)],
    );
    await run();
    await run();
    expect(warns).toEqual(['loops: a run was written by a newer program and is left as it is']);
  });

  test('the list of active runs that cannot be read is no list: the items pass goes on without it', async () => {
    const real = RunStore.prototype.active;
    let reads = 0;
    const spy = spyOn(RunStore.prototype, 'active').mockImplementation(function (this: RunStore) {
      reads += 1;
      return reads % 2 === 1 ? real.call(this) : Promise.reject(new Error('the runs cannot be read'));
    });
    try {
      const { warns, run } = await wire(() => undefined);
      await run();
      await settle(() => reads >= 2);
      expect(reads).toBeGreaterThanOrEqual(2);
      expect(warns).toEqual([]);
      await run();
      await settle(() => reads >= 4);
      expect(reads).toBeGreaterThanOrEqual(4);
    } finally {
      spy.mockRestore();
    }
  });
});
