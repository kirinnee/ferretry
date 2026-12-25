/**
 * The owner's items of the rounds never stand in the way of the rounds: a write that throws is one warning and the pass goes on, and the
 * same write is tried again at the next pass. One row for each place that says so.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { leadEndedItems } from '../../daemon/lib/items/lead-ended-items.ts';
import { stuckRunItems } from '../../daemon/lib/items/stuck-run-items.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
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

describe('an ended-lead item that cannot be written', () => {
  const LEAD = { lead: 'lead-1', name: 'Nova', tasks: ['F1'], stop: '1000' };
  const stopped = async () => ({ state: 'stopped' as const, stop: '1000' });

  test('the raise throws: one warning, the pass goes on, and the next pass raises it', async () => {
    const { warns, warn } = warnsOf();
    const broken = agendaOf({ raise: true });
    await leadEndedItems({ asks: () => broken.asks as never, leadNow: stopped, warn }).reconcile({ leads: [LEAD] });
    expect(warns.map(each => each[0])).toEqual(['an ended-lead item could not be raised']);
    expect(broken.calls.raise).toBe(1);
    const fine = agendaOf({});
    await leadEndedItems({ asks: () => fine.asks as never, leadNow: stopped, warn }).reconcile({ leads: [LEAD] });
    expect(fine.calls.raise).toBe(1);
    expect(warns).toHaveLength(1);
  });

  test('the close throws: one warning, the pass goes on, and the next pass closes it', async () => {
    const { warns, warn } = warnsOf();
    const running = async () => ({ state: 'running' as const });
    const broken = agendaOf({ close: true }, ['i1']);
    await leadEndedItems({ asks: () => broken.asks as never, leadNow: running, warn }).reconcile({
      leads: [],
      complete: true,
    });
    expect(warns.map(each => each[0])).toEqual(['an ended-lead item could not be settled']);
    expect(broken.calls.close).toBe(1);
    const fine = agendaOf({}, ['i1']);
    await leadEndedItems({ asks: () => fine.asks as never, leadNow: running, warn }).reconcile({
      leads: [],
      complete: true,
    });
    expect(fine.calls.close).toBe(1);
    expect(warns).toHaveLength(1);
  });
});

describe('a stuck-run item that cannot be written', () => {
  test('the raise throws: one warning, the pass goes on, and the next pass raises it', async () => {
    const { warns, warn } = warnsOf();
    const run = {
      task: 'F1',
      generation: 1,
      line: 'Stuck since 4:05 PM: Ferretry could not carry out a step of this round. It keeps trying by itself.',
      kind: 'step' as const,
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

  const wire = async (asks: () => never | undefined) => {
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
    const off = { current: () => undefined };
    buildRounds({
      kernel: kernel as never,
      watch: { show: async () => undefined } as never,
      db: w.db,
      store,
      rounds,
      needs: { ferrets: { rosterComplete: async () => true, get: async () => undefined } as never },
      reconciler: {} as never,
      tries: () => ({}) as never,
      uses: {
        board: off,
        asks: { current: asks },
        conversation: off,
        placement: off,
        pulls: off,
        runtimes: off,
        usage: off,
      },
    });
    const job = jobs.find(each => each.id === 'loops-rounds');
    if (job === undefined) throw new Error('the rounds registered no job');
    return { warns, run: job.run, db: w.db };
  };
  const settle = async (until: () => boolean) => {
    for (let spent = 0; spent < 100 && !until(); spent += 1) await new Promise(resolve => setTimeout(resolve, 10));
  };

  test('an agenda that throws is one warning, and the next pass looks again', async () => {
    const { warns, run } = await wire(() => {
      throw new Error('the agenda is not there');
    });
    await run();
    await settle(() => warns.length > 0);
    expect(warns).toEqual(['loops: the owner items of the rounds could not be updated']);
    await run();
    await settle(() => warns.length > 1);
    expect(warns).toHaveLength(2);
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
    let reads = 0;
    const spy = spyOn(RunStore.prototype, 'active').mockImplementation(async () => {
      reads += 1;
      throw new Error('the runs cannot be read');
    });
    try {
      const { warns, run } = await wire(() => undefined);
      await run();
      // A second pass starts only once the first is over, so its read says that the first one went on to its end.
      for (let looks = 0; looks < 100 && reads < 2; looks += 1) {
        await new Promise(resolve => setTimeout(resolve, 10));
        await run();
      }
      expect(reads).toBeGreaterThanOrEqual(2);
      expect(warns).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});
