/**
 * What the rebuild loop's wiring answers where the engine does not ask it: the context of a weighing, an answer put in the book, the
 * round limit and the warnings. Built through the round runner's own builder, over the real rows and the real book.
 */
import { describe, expect, it } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { REBUILD_BOOKS } from '../../contract/index.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { buildRounds } from '../../daemon/lib/rounds/wiring.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { CONFIG } from '../support/rounds-rig.ts';
import { world } from '../support/world.ts';

const SHA = 'd'.repeat(40);
const OFF = { current: () => undefined };

const wired = async () => {
  const w = await world();
  const store = new LoopsStore(w.db);
  const rounds = new RoundStore(store, w.db);
  const warned: string[] = [];
  const kicked: string[] = [];
  const added: string[] = [];
  const folder = new MemoryStateFolder(() => 1_000);
  const wiring = buildRounds({
    kernel: {
      log: { warn: (what: string) => void warned.push(what) },
      clock: { nowMs: () => 1_000 },
      jobs: { add: (job: { id: string }) => void added.push(job.id), kick: (id: string) => void kicked.push(id) },
      config: { file: () => ({ build: { rounds: 7 } }), collection: () => ({ get: () => undefined }) },
      roots: {},
      spawn: () => undefined,
      state: folder.port([REBUILD_BOOKS]),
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
  const insert = async (task: string, config: string) =>
    await w.db.exec(
      'INSERT INTO round_runs (task, project, lead, state, reason, config, started_at, ended_at) VALUES (?, ?, ?, ?, NULL, ?, 1, NULL)',
      [task, 'unfiled', 'fy-lead', 'active', config],
    );
  return { wiring, rounds, warned, kicked, added, insert };
};

describe('the answers of a loop, as the wiring takes them', () => {
  it('should give the commit of a round and nothing else yet, and refuse a round that is not there', async () => {
    const { wiring, rounds } = await wired();
    await rounds.openRound('open-1', { task: 'F12', n: 1, startedAt: 1, headSha: SHA });

    expect(await wiring.rebuild.answers.weighContext('F12', { role: 'dampener', generation: 1, round: 1, open: true })).toEqual({
      head: SHA,
      findings: [],
      unsettled: [],
    });
    await expect(
      wiring.rebuild.answers.weighContext('F12', { role: 'dampener', generation: 1, round: 4, open: true }),
    ).rejects.toThrow('round 4 of F12 is not there');
  });

  it('should write an answer in the task’s book and ask the loop to look at once', async () => {
    const { wiring, kicked, added } = await wired();

    const recorded = await wiring.rebuild.answers.sink.record(
      'F12',
      { generation: 1, round: 1, at: 5 },
      { kind: 'checkpoint', by: 'fy-checker', answer: { answer: 'go-on', why: 'it is worth it' } },
    );

    expect((await wiring.rebuild.answers.readBook('F12')).checkpoints).toHaveLength(1);
    expect(recorded).toBeDefined();
    expect(kicked).toHaveLength(1);
    expect(added).toContain(kicked[0] ?? '');
  });
});

describe('what the wiring reads and says for a loop', () => {
  it('should take the round limit from the settings files, and say where a loop stands', async () => {
    const { wiring, rounds, insert } = await wired();
    await insert('F12', JSON.stringify({ ...CONFIG, loop: 'rebuild' }));
    await rounds.openRound('open-1', { task: 'F12', n: 1, startedAt: 1, headSha: SHA });

    const [now] = await wiring.rebuild.now.all();

    expect(now?.now).toMatchObject({ kind: 'working', round: 1, of: 7 });
  });

  it('should warn, and tell nobody, when a change of a loop cannot be read, and when a run was written by a newer program', async () => {
    const { wiring, runs, warned, insert } = await wired().then(each => ({ ...each, runs: each.wiring.runs }));
    await insert('F13', JSON.stringify({ ...CONFIG, loop: 'another' }));
    const heard: string[] = [];
    wiring.rebuild.now.subscribe(row => void heard.push(row.task));

    expect(await runs.active()).toEqual([]);
    wiring.rebuild.now.changed('F13');
    for (let turn = 0; turn < 50 && !warned.includes('loops: where a loop stands could not be told'); turn += 1)
      await Promise.resolve();

    expect(warned).toContain('loops: a run was written by a newer program and is left as it is');
    expect(warned).toContain('loops: where a loop stands could not be told');
    expect(heard).toEqual([]);
  });
});
