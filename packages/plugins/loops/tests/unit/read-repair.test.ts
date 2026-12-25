import { describe, expect, it } from 'bun:test';
import { ok } from '@ferretry/std';
import { BookSchema, EMPTY_BOOK, type RoundRunRow } from '../../contract/index.ts';
import { resultsWiring } from '../../daemon/lib/rebuild/pass-results-wiring.ts';
import type { ResultRecordOut } from '../../daemon/lib/rebuild/results.ts';
import { passedAt } from '../../daemon/lib/rebuild/small-notes.ts';
import { facts } from '../support/rounds-facts.ts';
import { world } from '../support/world.ts';
import { PROVED, type RebuildRig, act, playOut, rebuildRig } from '../support/rebuild-rig.ts';

const PASSED = 'c'.repeat(40);
const MADE = 'e'.repeat(40);

/** The repair wiring over the real rows and the real book of a rig, as a daemon that has just started holds it. */
const started = (r: RebuildRig, over: { readonly duringChecks?: () => Promise<void>; readonly nobody?: boolean; readonly stubborn?: boolean } = {}) => {
  const seen = { handed: [] as ResultRecordOut[], landed: [] as string[], stopped: [] as string[] };
  const jobs: { run: () => Promise<void> }[] = [];
  const { repair } = resultsWiring({
    kernel: { jobs: { add: (job: { run: () => Promise<void> }) => void jobs.push(job), kick: () => undefined } } as never,
    board: () => ({ work: { loopResult: async (_task: string, record: ResultRecordOut) => (seen.handed.push(record), { ok: true }) } }) as never,
    parts: { runs: r.runs, board: { facts: async () => facts() }, limits: r.fakes.limits } as never,
    books: r.books,
    seats: r.seats,
    tries: {
      open: async () => ok({ path: '/loops/F12-repair-5', squash: async () => ok({ kind: 'commit', sha: MADE }) } as never),
      land: async (_run, commit) => (seen.landed.push(commit), ok({ branch: 'loop/F12' })),
      close: async () => ok({}),
    },
    ferrets: {
      start: async () => ok({ ferret: 'fy-repair' }),
      look: async () => ({ standing: 'ended' }),
      stopAll: async ferret => (seen.stopped.push(ferret), over.stubborn === true ? 1 : 0),
      leadStanding: async () => 'live',
    },
    commands: {
      reaches: () => true,
      open: async () =>
        ok({
          run: async () => (await over.duringChecks?.(), { exitCode: over.nobody === true ? null : 0, timedOut: false, tail: '' }),
          close: async () => undefined,
        }),
    },
    nowMs: () => r.fakes.now,
    settings: () => r.fakes.settings,
    warn: () => undefined,
  });
  return { seen, repair, look: async () => await jobs[0]?.run() };
};

/** F12 has passed, its owner pressed "Repair them all" and the ferret of the repair has ended. */
const repaired = async (): Promise<{ readonly r: RebuildRig; readonly run: RoundRunRow }> => {
  const r = await rebuildRig();
  await playOut(r, {});
  const run = await r.run();
  if (run?.state !== 'passed') throw new Error('the loop did not pass');
  await r.books.beginRepair('F12', { generation: run.generation, at: 5, sha: PASSED, ferret: 'fy-repair', startedAt: 1, state: 'working' });
  return { r, run };
};

describe('reader: a repair and a newer run', () => {
  it('R13 a repair is found after a restart also while a newer run of its task goes on', async () => {
    const { r } = await repaired();
    await r.start('start-2');
    const { seen, look } = started(r);

    await look();

    expect(seen.handed).toHaveLength(1);
  });
});

describe('reader: the press on an item the owner has', () => {
  it('R14 "Repair them all" is never lost, also while the branch of the passed loop cannot be moved yet', async () => {
    const r = await rebuildRig(fakes => {
      fakes.landError = 'the branch holds other work';
    });
    for (let look = 0; look < 6; look += 1) {
      await r.tick();
      await act(r, {
        review: () => ({ findings: [{ ...PROVED, lens: 'rules' }] }),
        weigh: found => ({
          places: found.map(each => ({ place: 'note', finding: each.id, why: 'nobody meets it', line: 'a small thing' })),
          earlier: [],
          keep: [],
        }),
      });
    }
    const run = await r.run();
    expect(run?.state).toBe('active');
    const at = passedAt(await r.book(), run?.generation ?? 0);
    expect(at).toBeDefined();

    const { repair, look } = started(r);
    const pressed = await repair.repair('F12', at ?? 0);
    // The press only writes its row: the job makes the folder and starts the ferret at its next look.
    await look();

    // Either the item is not there yet, or its press works.
    expect({ shown: r.fakes.results.length > 0, pressed: pressed.kind }).toEqual(
      r.fakes.results.length > 0 ? { shown: true, pressed: 'waits' } : { shown: false, pressed: pressed.kind },
    );
    expect((await r.book()).repairs.map(({ state, ferret }) => ({ state, ferret }))).toEqual([{ state: 'working', ferret: 'fy-repair' }]);
  });
});

describe('reader: who takes the press', () => {
  it('R15 Loops takes "Repair them all" from the Board', async () => {
    const w = await world();
    const taken = w.contribution('board.result-repair') as readonly { readonly id: string }[] | undefined;
    await w.host.stop();

    expect(taken?.map(each => each.id)).toEqual(['loops']);
  });
});

/** A red row here is a note, not a block. */
describe('reader: notes', () => {
  it('N5 a book written before there were repairs is read', () => {
    const { repairs: _repairs, ...before } = EMPTY_BOOK;
    expect(BookSchema.safeParse(before).success).toBe(true);
  });

  it('N6 a newer run that begins while the checks of a repair run keeps the branch', async () => {
    const { r } = await repaired();
    const { seen, look } = started(r, { duringChecks: async () => void (await r.start('start-2')) });

    await look();

    expect(seen.landed).toEqual([]);
  });

  it('N7 the helpers of the repair ferret are stopped before its work is committed', async () => {
    const { r } = await repaired();
    const { seen, look } = started(r);

    await look();

    expect(seen.stopped).toEqual(['fy-repair']);
  });

  it('N8 checks that could not be started are not told as checks that failed', async () => {
    const { r } = await repaired();
    const { seen, look } = started(r, { nobody: true });

    await look();

    expect(seen.handed.map(each => each.words).join()).not.toContain('checks failed on its work');
  });

  it('N10 a repair whose helpers cannot be stopped is told after its ten minutes, never silent for ever', async () => {
    const { r } = await repaired();
    const { seen, look } = started(r, { stubborn: true });

    for (let minute = 0; minute <= 30; minute += 1) {
      await look();
      r.fakes.advance(60_000);
    }

    expect(seen.landed).toEqual([]);
    expect(seen.handed).toHaveLength(1);
  });
});
