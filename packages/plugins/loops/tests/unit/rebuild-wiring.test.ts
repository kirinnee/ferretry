/** What the loop is built from: whose settings count, what an answer sets going, and which standstills reach the owner. */
import { describe, expect, it, spyOn } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { LOOP_CEILING_CONFIG, REBUILD_BOOKS } from '../../contract/index.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { StepFailing } from '../../daemon/lib/rounds/step-failing.ts';
import { buildRounds } from '../../daemon/lib/rounds/wiring.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { world } from '../support/world.ts';

const HEAD = 'a'.repeat(40);
const CONFIG = JSON.stringify({ folder: '/w', runtimes: { builder: 'a', reviewers: ['b'] }, loop: 'rebuild' });

const wire = async () => {
  const w = await world();
  const store = new LoopsStore(w.db);
  const jobs = new Map<string, () => Promise<void>>();
  const kicks: string[] = [];
  const warns: string[] = [];
  const raised: string[] = [];
  const off = { current: () => undefined };
  const wiring = buildRounds({
    kernel: {
      log: { warn: (what: string) => void warns.push(what), info: () => undefined },
      clock: { nowMs: () => 1_000, after: () => () => undefined },
      jobs: {
        add: (job: { id: string; run: () => Promise<void> }) => void jobs.set(job.id, job.run),
        kick: (id: string) => void kicks.push(id),
      },
      config: {
        file: (file: unknown) => (file === LOOP_CEILING_CONFIG ? { build: { rounds: 5 } } : undefined),
        collection: () => ({ get: (project: string) => (project === 'own' ? { build: { rounds: 3 } } : undefined) }),
      },
      state: new MemoryStateFolder(() => 1_000).port([REBUILD_BOOKS]),
      roots: {},
      spawn: () => undefined,
    } as never,
    watch: { show: async () => undefined } as never,
    db: w.db,
    store,
    rounds: new RoundStore(store, w.db),
    reconciler: {} as never,
    tries: () => ({}) as never,
    needs: { ferrets: { rosterComplete: async () => true, get: async () => undefined } as never },
    uses: {
      board: off,
      asks: {
        current: () =>
          ({
            find: async () => ({ rows: [] }),
            raise: async (item: { about: { ref: string } }) => void raised.push(item.about.ref),
          }) as never,
      },
      pulls: off,
      conversation: off,
      placement: off,
      runtimes: off,
      usage: off,
    },
  });
  const run = (task: string, project = 'unfiled'): void => {
    w.db.exec(
      "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at, ended_at, generation) VALUES (?, ?, 'fy-lead', 'active', NULL, ?, 1, NULL, 1)",
      [task, project, CONFIG],
    );
    w.db.exec(
      "INSERT INTO rounds (task, n, head_sha, state, started_at, generation) VALUES (?, 1, ?, 'building', 1, 1)",
      [task, HEAD],
    );
  };
  const job = async (id: string): Promise<void> => {
    const found = jobs.get(id);
    if (found === undefined) throw new Error(`no job is called ${id}`);
    await found();
  };
  return { wiring, run, job, kicks, warns, raised };
};
const settle = async (until: () => boolean): Promise<void> => {
  for (let spent = 0; spent < 200 && !until(); spent += 1) await new Promise(resolve => setTimeout(resolve, 10));
};

describe('the loop as it is wired', () => {
  it('should take the round limit of the project before the one of the machine', async () => {
    const { wiring, run } = await wire();
    run('F1', 'own');
    run('F2');

    const limits = (await wiring.rebuild.now.all()).map(each => [each.task, 'of' in each.now ? each.now.of : undefined]);

    expect(Object.fromEntries(limits)).toEqual({ F1: 3, F2: 5 });
  });

  it('should hold a weighing against the round’s own commit, and refuse a round that is not there', async () => {
    const { wiring, run } = await wire();
    run('F1');

    expect(await wiring.rebuild.answers.weighContext('F1', { generation: 1, round: 1 })).toEqual({
      head: HEAD,
      findings: [],
      unsettled: [],
    });
    await expect(wiring.rebuild.answers.weighContext('F1', { generation: 1, round: 2 })).rejects.toThrow(
      'round 2 of F1 is not there',
    );
  });

  it('should look at the loop at once when an answer was written down', async () => {
    const { wiring, run, kicks } = await wire();
    run('F1');

    const recorded = await wiring.rebuild.answers.sink.record(
      'F1',
      { generation: 1, round: 1, at: 1_000 },
      { kind: 'checkpoint', by: 'fy-thinks', answer: { answer: 'go-on', why: 'the plan can be reached' } },
    );

    expect(recorded).toBe('first');
    expect((await wiring.rebuild.answers.readBook('F1')).checkpoints).toHaveLength(1);
    expect(kicks).toEqual(['loops-rebuild']);
  });

  it('should write a step that failed into the log and keep the run, while the Board is off', async () => {
    const { wiring, run, job, warns } = await wire();
    run('F1');

    await job('loops-rebuild');
    await wiring.rebuild.idle();

    expect(warns).toContain('loops: a loop step failed');
    expect((await wiring.runs.get('F1'))?.state).toBe('active');
  });

  it('should ask the owner about a run that stands still, and not about one that ended while it did', async () => {
    const { run, job, raised } = await wire();
    run('F1');
    const still = { generation: 1, line: 'Waiting since 4:05 PM.', kind: 'busy', cause: 'load', sinceMs: 1 } as const;
    const spy = spyOn(StepFailing.prototype, 'stuckRuns').mockReturnValue([
      { ...still, task: 'F1' },
      { ...still, task: 'F1', generation: 2 },
      { ...still, task: 'F2' },
    ]);
    try {
      await job('loops-rounds');
      await settle(() => raised.length > 0);
      expect(raised).toEqual(['F1']);
    } finally {
      spy.mockRestore();
    }
  });
});
