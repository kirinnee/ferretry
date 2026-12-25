/**
 * The last holes of "Repair them all": a repair that is forgotten, loses its checks, lands under a newer run, runs for ever or is told
 * to nobody. Two rigs: a small one around `RepairAll` (clocks, gate, helpers, checks), and the real rows and book of a run that has
 * passed (a restart, a newer run, a Board that is not there). The rows of the second one are the reader's (R13, R14, N5 to N8).
 */
import { describe, expect, it } from 'bun:test';
import { ok } from '@ferretry/std';
import { type Book, BookSchema, EMPTY_BOOK, type RoundRunRow } from '../../contract/index.ts';
import { BookStore } from '../../daemon/lib/rebuild/book-store.ts';
import { resultsWiring } from '../../daemon/lib/rebuild/pass-results-wiring.ts';
import { REPAIR_TROUBLE_MS, RepairAll, type RepairDeps } from '../../daemon/lib/rebuild/repair.ts';
import type { ResultRecordOut } from '../../daemon/lib/rebuild/results.ts';
import type { SeatStop } from '../../daemon/lib/rebuild/ports.ts';
import { passedAt } from '../../daemon/lib/rebuild/small-notes.ts';
import { facts } from '../support/rounds-facts.ts';
import { PROVED, type RebuildRig, act, playOut, rebuildRig } from '../support/rebuild-rig.ts';

const MINUTE = 60_000;
const SHA = 'c'.repeat(40);
const MADE = 'd'.repeat(40);
const PASSED = SHA;

// ── the small rig: RepairAll over made-up ports ────────────────────────────────────────────────────────────────────────

const runRow = (over: Partial<RoundRunRow> = {}): RoundRunRow => ({
  task: 'F1',
  project: 'unfiled',
  lead: 'lead-1',
  state: 'passed',
  reason: null,
  config: { folder: '/w/x', runtimes: { builder: 'b', fixer: 'fx', reviewers: ['r'] } },
  startedAt: 1,
  endedAt: null,
  generation: 2,
  ...over,
});
const NOTED: Book = {
  ...EMPTY_BOOK,
  tries: [{ generation: 2, round: 1, at: 1_000, base: 'a'.repeat(40), sha: SHA, sentBack: 0, passed: true }],
  weighings: [
    {
      generation: 2,
      round: 1,
      at: 2_000,
      by: 'f-d',
      weighing: {
        sha: SHA,
        places: [{ place: 'note', finding: 'fnd-1', why: 'x', line: 'rename the helper' }],
        earlier: [],
        keep: [],
      },
    },
  ],
};

const small = (book: Book = NOTED) => {
  let held = book;
  const port = {
    read: async () => ({ ok: true as const, value: held }),
    update: async (_state: unknown, next: (current: Book | undefined) => Book) => {
      held = next(held);
      return { ok: true as const };
    },
  };
  const seen = {
    started: 0,
    stopped: [] as string[],
    ranOn: [] as string[],
    landed: [] as string[],
    closed: 0,
    handed: [] as ResultRecordOut[],
  };
  const world = {
    run: runRow() as RoundRunRow | undefined,
    now: 1_000_000,
    shut: undefined as string | undefined,
    stopLeft: 0,
    /** Who ended the repair ferret before it said it was done; `undefined`: it finished by itself. */
    stop: undefined as SeatStop | undefined,
    openRefused: false,
    squashError: false,
    landRefused: false,
    /** `undefined`: green; a number: that exit code; `null`: the check could not be started. */
    exit: undefined as number | null | undefined,
    /** Something happens while the checks run. */
    duringChecks: undefined as (() => void) | undefined,
  };
  const deps: RepairDeps = {
    run: async () => world.run,
    books: new BookStore(port as never),
    facts: async () => ({ title: 'Add the switch', words: '', checks: ['unit'] }),
    checks: async () => [{ kind: 'run', command: 'unit', proves: [] }],
    minutes: () => 90,
    shut: async () => world.shut,
    tries: {
      open: async () =>
        world.openRefused
          ? { ok: false as const, error: 'the base is gone' }
          : {
              ok: true as const,
              value: {
                path: '/home-worktrees/loops/F1-repair-2000',
                squash: async () =>
                  world.squashError
                    ? { ok: false as const, error: 'git said no' }
                    : { ok: true as const, value: { kind: 'commit' as const, sha: MADE } },
              } as never,
            },
      land: async (_run, sha) => {
        if (world.landRefused) return { ok: false as const, error: 'the branch is locked' };
        seen.landed.push(sha);
        return { ok: true as const, value: { branch: 'loop/F1' } };
      },
      close: async () => {
        seen.closed++;
        return { ok: true as const, value: {} };
      },
    },
    ferrets: {
      start: async () => {
        seen.started++;
        return { ok: true as const, value: { ferret: 'f-fix' } };
      },
      look: async () => ({ standing: 'ended' as const, stop: world.stop }),
      stopAll: async ferret => {
        seen.stopped.push(ferret);
        return world.stopLeft;
      },
      leadStanding: async () => 'live' as const,
    },
    commands: {
      reaches: () => true,
      open: async () =>
        ok({
          run: async ({ command }: { command: string }) => {
            seen.ranOn.push(command);
            world.duringChecks?.();
            return world.exit === null
              ? { exitCode: null, timedOut: false, tail: 'Terminals is not ready' }
              : { exitCode: world.exit ?? 0, timedOut: false, tail: '' };
          },
          close: async () => undefined,
        }),
    },
    board: { loopResult: async (_task, record) => void seen.handed.push(record) },
    tellLead: async () => undefined,
    endedTasks: async () => ['F1'],
    nowMs: () => world.now,
    kick: () => undefined,
    warn: () => undefined,
  };
  return { seen, world, held: () => held, repair: new RepairAll(deps) };
};

/** Pressed, the job started its ferret, and that has ended. */
const pressed = async () => {
  const it = small();
  await it.repair.press('F1', 2_000);
  await it.repair.settle();
  return it;
};

describe('a repair that cannot make up its mind about what is wrong', () => {
  it('9 errors that take turns do not wipe each other’s ten minutes: it ends with a result', async () => {
    const { world, seen, repair } = await pressed();
    world.openRefused = true;
    await repair.settle();
    world.now += 5 * MINUTE;
    world.openRefused = false;
    world.squashError = true;
    await repair.settle();
    world.now += 6 * MINUTE;
    world.squashError = false;
    world.openRefused = true;
    await repair.settle();
    expect(seen.handed).toHaveLength(1);
    expect(seen.handed[0]?.words).toContain('could not be finished: its folder could not be opened');
  });

  it('keeps no clock across a step that went through', async () => {
    const { world, seen, repair } = await pressed();
    world.openRefused = true;
    await repair.settle();
    // A look that goes through (it only waits for the loop's own branch): the clock of the first trouble is let go.
    world.now += 9 * MINUTE;
    world.openRefused = false;
    world.run = runRow({ state: 'active' });
    await repair.settle();
    world.now += 9 * MINUTE;
    world.run = runRow({ state: 'passed' });
    world.openRefused = true;
    await repair.settle();
    expect(seen.handed).toEqual([]);
    expect(REPAIR_TROUBLE_MS).toBe(10 * MINUTE);
  });
});

describe('a repair ferret that was stopped half way', () => {
  it.each([
    ['its login ran out of what it may spend', 'limit'],
    ['the owner stopped it', 'other'],
  ] as const)('has nothing of its half work committed or landed: %s', async (why, by) => {
    const { world, seen, repair } = await pressed();
    world.stop = { by, why, atMs: world.now };
    await repair.settle();
    await repair.settle();
    expect(seen.ranOn).toEqual([]);
    expect(seen.landed).toEqual([]);
    expect(seen.handed).toHaveLength(1);
    expect(seen.handed[0]?.words).toContain(`The repair could not be finished: ${why}.`);
    expect(seen.handed[0]?.words).toContain('The small notes are still open: ask the ferret of the task');
    expect(seen.handed[0]).toMatchObject({ repair: 'not-landed' });
  });

  it('is asked again for ten minutes while nobody can say who ended it, then told', async () => {
    const { world, seen, repair } = await pressed();
    world.stop = { by: 'unread', why: 'it ended before it said it was done', atMs: world.now };
    await repair.settle();
    expect(seen.handed).toEqual([]);
    world.now += REPAIR_TROUBLE_MS;
    await repair.settle();
    await repair.settle();
    expect(seen.landed).toEqual([]);
    expect(seen.handed).toHaveLength(1);
  });

  it('lands as before once the cause says that it finished', async () => {
    const { world, seen, repair } = await pressed();
    world.stop = { by: 'unread', why: 'it ended before it said it was done', atMs: world.now };
    await repair.settle();
    world.stop = undefined;
    await repair.settle();
    expect(seen.landed).toEqual([MADE]);
  });
});

describe('the helpers of the repair ferret', () => {
  it('7 are stopped before the work is committed, and a folder with one that will not stop is not touched', async () => {
    const { world, seen, repair } = await pressed();
    world.stopLeft = 1;
    await repair.settle();
    expect(seen.stopped).toEqual(['f-fix']);
    expect(seen.ranOn).toEqual([]);
    expect(seen.closed).toBe(0);
    expect(seen.handed).toEqual([]);
    world.stopLeft = 0;
    await repair.settle();
    expect(seen.landed).toEqual([MADE]);
  });

  it('N10 that never stop are told after ten minutes, and nothing of the work is taken', async () => {
    const { world, seen, repair } = await pressed();
    world.stopLeft = 1;
    await repair.settle();
    world.now += REPAIR_TROUBLE_MS;
    await repair.settle();
    await repair.settle();
    expect(seen.handed).toHaveLength(1);
    expect(seen.handed[0]?.words).toContain('still runs and could not be stopped');
    expect(seen.handed[0]).toMatchObject({ repair: 'not-landed' });
    expect(seen.landed).toEqual([]);
    expect(seen.closed).toBe(0);
  });
});

describe('the checks of a repair', () => {
  it('8 that could not be STARTED are no red: tried again, then said as "could not be run"', async () => {
    const { world, seen, repair } = await pressed();
    world.exit = null;
    await repair.settle();
    expect(seen.handed).toEqual([]);
    world.now += REPAIR_TROUBLE_MS + 1;
    await repair.settle();
    expect(seen.handed).toHaveLength(1);
    expect(seen.handed[0]?.words).toContain('its checks could not be run');
    expect(seen.handed[0]?.words).not.toContain('failed');
    expect(seen.landed).toEqual([]);
  });

  it('that ran and failed are red, and said so', async () => {
    const { world, seen, repair } = await pressed();
    world.exit = 1;
    await repair.settle();
    expect(seen.handed[0]?.words).toContain('checks failed on its work');
    expect(seen.handed[0]).toMatchObject({ repair: 'not-landed', at: 2_001 });
  });

  it('6 stay green in the row while the branch cannot be moved: they run once, not at every look', async () => {
    const { world, held, seen, repair } = await pressed();
    world.landRefused = true;
    await repair.settle();
    await repair.settle();
    await repair.settle();
    expect(seen.ranOn).toEqual(['unit']);
    expect(held().repairs[0]).toMatchObject({ made: MADE, green: true });
    world.landRefused = false;
    await repair.settle();
    expect(seen.ranOn).toEqual(['unit']);
    expect(seen.landed).toEqual([MADE]);
    // The result says it is a repair that landed, under a time of its own, so the Board raises a NEW item and never the pass's.
    expect(seen.handed).toHaveLength(1);
    expect(seen.handed[0]).toMatchObject({ repair: 'landed', at: 2_001 });
  });

  it('4 are followed by a new question: a run that began meanwhile keeps the branch', async () => {
    const { world, seen, repair } = await pressed();
    world.duringChecks = () => {
      world.run = runRow({ state: 'active', generation: 3 });
    };
    await repair.settle();
    expect(seen.landed).toEqual([]);
    expect(seen.handed[0]?.words).toContain('Nothing was put on loop/F1');
  });
});

describe('a repair and the owner who stopped all loops', () => {
  it('8 does not start while they are stopped, and starts by itself when they run again', async () => {
    const it = small();
    it.world.shut = 'all loops are stopped';
    expect(await it.repair.press('F1', 2_000)).toEqual({ kind: 'waits', why: 'all loops are stopped' });
    await it.repair.settle();
    expect(it.seen.started).toBe(0);
    expect(it.held().repairs[0]).toMatchObject({ state: 'starting', ferret: null });
    it.world.shut = undefined;
    await it.repair.settle();
    expect(it.seen.started).toBe(1);
  });
});

describe('a press while the loop still waits for its branch', () => {
  const active = () => {
    const it = small();
    it.world.run = runRow({ state: 'active' });
    return it;
  };

  it('10 starts the repair once the build was judged good', async () => {
    const it = active();
    expect((await it.repair.press('F1', 2_000)).kind).toBe('waits');
    await it.repair.settle();
    expect(it.seen.started).toBe(1);
  });

  it('is still refused for a build that the program did not judge good', async () => {
    const unjudged = small({
      ...NOTED,
      tries: [{ generation: 2, round: 1, at: 1_000, base: 'a'.repeat(40), sha: SHA, sentBack: 0 }],
    });
    unjudged.world.run = runRow({ state: 'active' });
    expect(await unjudged.repair.press('F1', 2_000)).toEqual({ kind: 'nothing', why: 'the loop has not passed' });
  });

  it('puts its commit on the branch only after the loop’s own pass has', async () => {
    const it = active();
    await it.repair.press('F1', 2_000);
    await it.repair.settle();
    await it.repair.settle();
    expect(it.seen.landed).toEqual([]);
    expect(it.seen.handed).toEqual([]);
    it.world.run = runRow({ state: 'passed' });
    await it.repair.settle();
    expect(it.seen.landed).toEqual([MADE]);
    expect(it.seen.ranOn).toEqual(['unit']);
  });
});

// ── the real rows: a restart, a newer run, a Board that is not there ───────────────────────────────────────────────────

const started = (
  r: RebuildRig,
  over: { readonly duringChecks?: () => Promise<void>; readonly nobody?: boolean; readonly board?: boolean } = {},
) => {
  const seen = { handed: [] as ResultRecordOut[], landed: [] as string[], stopped: [] as string[], started: 0 };
  const jobs: { run: () => Promise<void> }[] = [];
  const { repair } = resultsWiring({
    kernel: {
      jobs: { add: (job: { run: () => Promise<void> }) => void jobs.push(job), kick: () => undefined },
    } as never,
    board: () =>
      over.board === false
        ? undefined
        : ({
            work: {
              loopResult: async (_task: string, record: ResultRecordOut) => {
                seen.handed.push(record);
                return { ok: true };
              },
            },
          } as never),
    parts: { runs: r.runs, board: { facts: async () => facts() }, limits: r.fakes.limits } as never,
    books: r.books,
    seats: r.seats,
    tries: {
      open: async () =>
        ok({ path: '/loops/F12-repair-5', squash: async () => ok({ kind: 'commit', sha: MADE }) } as never),
      land: async (_run, commit) => {
        seen.landed.push(commit);
        return ok({ branch: 'loop/F12' });
      },
      close: async () => ok({}),
    },
    ferrets: {
      start: async () => {
        seen.started++;
        return ok({ ferret: 'fy-repair' });
      },
      look: async () => ({ standing: 'ended' }),
      stopAll: async ferret => {
        seen.stopped.push(ferret);
        return 0;
      },
      leadStanding: async () => 'live',
    },
    commands: {
      reaches: () => true,
      open: async () =>
        ok({
          run: async () => {
            await over.duringChecks?.();
            return { exitCode: over.nobody === true ? null : 0, timedOut: false, tail: '' };
          },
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
  await r.books.beginRepair('F12', {
    generation: run.generation,
    at: 5,
    sha: PASSED,
    ferret: 'fy-repair',
    startedAt: 1,
    state: 'working',
  });
  return { r, run };
};

describe('a repair on the real rows', () => {
  it('R13 is found after a restart also while a newer run of its task goes on', async () => {
    const { r } = await repaired();
    await r.start('start-2');
    const { seen, look } = started(r);
    await look();
    expect(seen.handed).toHaveLength(1);
  });

  it('R14 is never lost while the passed loop still waits for its branch, also after a restart', async () => {
    const r = await rebuildRig(fakes => {
      fakes.landError = 'the branch holds other work';
    });
    for (let look = 0; look < 6; look += 1) {
      await r.tick();
      await act(r, {
        review: () => ({ findings: [{ ...PROVED, lens: 'rules' }] }),
        weigh: found => ({
          places: found.map(each => ({
            place: 'note',
            finding: each.id,
            why: 'nobody meets it',
            line: 'a small thing',
          })),
          earlier: [],
          keep: [],
        }),
      });
    }
    const run = await r.run();
    expect(run?.state).toBe('active');
    const at = passedAt(await r.book(), run?.generation ?? 0) ?? 0;
    const first = started(r);
    expect((await first.repair.repair('F12', at)).kind).toBe('waits');
    await first.look();
    expect(first.seen.started).toBe(1);
    // A restart: a fresh wiring finds the repair although its run has not ended.
    const fresh = started(r);
    await fresh.look();
    expect(fresh.seen.landed).toEqual([]);
    expect((await r.book()).repairs).toHaveLength(1);
    expect((await r.book()).repairs[0]?.state).not.toBe('done');
  });

  it('N5 a book written before there were repairs is read', () => {
    const { repairs: _repairs, ...before } = EMPTY_BOOK;
    const read = BookSchema.safeParse(before);
    expect(read.success).toBe(true);
    expect(read.success && read.data.repairs).toEqual([]);
  });

  it('N6 a newer run that begins while the checks run keeps the branch', async () => {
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

  it('7 is not done while no Board has taken its result, and is told when one has', async () => {
    const { r } = await repaired();
    const without = started(r, { board: false });
    await without.look();
    expect((await r.book()).repairs[0]?.state).toBe('landed');
    const withBoard = started(r);
    await withBoard.look();
    expect(withBoard.seen.handed).toHaveLength(1);
    expect((await r.book()).repairs[0]?.state).toBe('done');
  });
});
