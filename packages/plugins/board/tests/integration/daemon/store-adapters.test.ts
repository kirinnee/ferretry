import { afterEach, describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { BoardProjectId, TaskId } from '../../../contract/index.ts';
import { BoardFiles, BoardSwitchFiles, DefaultOnSince } from '../../../daemon/adapters/projects/index.ts';
import type { BoardDb } from '../../../daemon/adapters/store/lazy-db.ts';
import { SqliteFerretFocus } from '../../../daemon/adapters/store/focus-store.ts';
import { HeldLines } from '../../../daemon/adapters/store/held-lines.ts';
import { LeadNewsStore } from '../../../daemon/adapters/store/lead-news.ts';
import { PullsStore } from '../../../daemon/adapters/store/pulls.ts';
import { KernelLoopDecisions } from '../../../daemon/adapters/store/loop-decisions.ts';
import { KernelReviewMarks } from '../../../daemon/adapters/store/review-marks.ts';
import { KernelSweepMemory } from '../../../daemon/adapters/store/sweep-memory.ts';
import { BoardUnavailableError, EMPTY_SWEEP_MEMORY } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import manifest from '../../../manifest.ts';
import { boardTask } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { APPROVED_SPEC, workWorld } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const file = (name: string): StateFileDef<string, never> =>
  manifest.data.state.find(candidate => candidate.name === name) as never;
const SWEEP = file('sweep');
const BOARDS = file('boards');

const warnings = () => {
  const said: string[] = [];
  return { said, diagnostics: { warn: (message: string) => void said.push(message) } };
};

describe('where each ferret’s work is focused', () => {
  const rigs: BoardDbRig[] = [];
  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.dispose();
  });
  const over = (db: BoardDb, onTitle: (ferret: string, title: string) => Promise<void> = async () => undefined) => {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('f1') });
    const { said, diagnostics } = warnings();
    return { said, focus: new SqliteFerretFocus(db, ferrets, new KeyedSerial(), diagnostics, onTitle) };
  };
  const setup = async () => {
    const rig = await boardDbRig();
    rigs.push(rig);
    return { rig, ...over(rig.db) };
  };

  test('a focus, its anchor and a skip are kept per ferret and survive a restart', async () => {
    const { rig, focus } = await setup();
    expect(await focus.focusOf('f1')).toBeNull();
    expect(await focus.anchorOf('f1')).toBeNull();
    expect(await focus.skipOf('f1')).toBeNull();

    expect(await focus.setFocus('f1', { id: 'F1' } as never, undefined, { anchor: true })).toBe(true);
    expect(await focus.setFocus('f1', { id: 'F2' } as never)).toBe(true);
    expect(await focus.skip('f1', { reason: 'docs only', at: '2026-11-07T09:00:00.000Z' })).toBe(true);

    const again = over(rig.reopen().db).focus;
    expect(await again.focusOf('f1')).toEqual({ id: 'F2' });
    expect(await again.anchorOf('f1')).toEqual({ id: 'F1' });
    expect(await again.skipOf('f1')).toEqual({ reason: 'docs only', at: '2026-11-07T09:00:00.000Z' });
    await again.setFocus('f1', { id: 'F3' } as never);
    expect(await again.skipOf('f1')).toBeNull();
  });

  test('a ferret that does not exist, or is no ferret id, cannot be focused or skipped', async () => {
    const { focus } = await setup();

    expect(await focus.setFocus('ghost', { id: 'F1' } as never)).toBe(false);
    expect(await focus.setFocus('not a ferret id!', { id: 'F1' } as never)).toBe(false);
    expect(await focus.skip('ghost', { reason: 'x', at: '2026-11-07T09:00:00.000Z' })).toBe(false);
  });

  test('a title names the ferret’s work, and a title that cannot be set never undoes the focus', async () => {
    const rig = await boardDbRig();
    rigs.push(rig);
    const titles: string[] = [];
    const { focus } = over(rig.db, async (ferret, title) => {
      titles.push(`${ferret}:${title}`);
      if (title === 'Other') throw new Error('rename refused');
    });

    await focus.setFocus('f1', { id: 'F1' } as never, 'Badge colour');
    expect(await focus.setFocus('f1', { id: 'F2' } as never, 'Other')).toBe(true);

    expect(titles).toEqual(['f1:Badge colour', 'f1:Other']);
    expect(await focus.focusOf('f1')).toEqual({ id: 'F2' });
  });

  test('a focus that cannot be read is never read as no focus and a write is never reported done, and both are warned about', async () => {
    const broken = { ok: false, error: { kind: 'failed', message: 'disk gone' } } as never;
    const { focus, said } = over({ read: async () => broken, mutate: async () => broken } as never);

    await expect(focus.focusOf('f1')).rejects.toBeInstanceOf(BoardUnavailableError);
    await expect(focus.focusOfAll()).rejects.toBeInstanceOf(BoardUnavailableError);
    await expect(focus.setFocus('f1', { id: 'F1' } as never)).rejects.toBeInstanceOf(BoardUnavailableError);
    expect(said.some(line => line.includes('could not be read'))).toBe(true);
    expect(said.some(line => line.includes('could not be written'))).toBe(true);
  });

  test('a focus with no title hook set still works (the default title hook does nothing)', async () => {
    const rig = await boardDbRig();
    rigs.push(rig);
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('f1') });
    const focus = new SqliteFerretFocus(rig.db, ferrets, new KeyedSerial(), { warn: () => undefined });

    expect(await focus.setFocus('f1', { id: 'F1' } as never, 'A title')).toBe(true);
  });

  test('a page that is too large is read again in halves, and a stored ref that does not parse reads as no task', async () => {
    const reads: number[] = [];
    const db = {
      read: async (sql: string) => {
        const limit = Number(/LIMIT (\d+)/u.exec(sql)?.[1]);
        reads.push(limit);
        if (limit > 250) return { ok: false, error: { kind: 'too-large', bytes: 1, cap: 0 } };
        return { ok: true, value: [{ ferret: 'f1', task: '{ nope', anchor: null, skip_reason: null, skip_at: null }] };
      },
    } as never;

    const all = await over(db).focus.focusOfAll();

    expect(reads.slice(0, 2)).toEqual([500, 250]);
    expect(all.get('f1')).toBeNull();
  });
});

describe('the board sweep’s memory', () => {
  const setup = (folder = new MemoryStateFolder()) => {
    const { said, diagnostics } = warnings();
    return { folder, said, memory: new KernelSweepMemory(folder.port([SWEEP]), SWEEP as never, diagnostics) };
  };

  test('reads as a fresh start before the first sweep, then as what the last sweep wrote', async () => {
    const { folder, memory } = setup();
    expect(await memory.read()).toEqual(EMPTY_SWEEP_MEMORY);
    const swept = { ...EMPTY_SWEEP_MEMORY, sweptAt: '2026-11-07T09:00:00.000Z' as never };

    await memory.write(swept);

    expect(await setup(folder).memory.read()).toEqual(swept);
  });

  test('a damaged memory reads as a fresh start and says so, costing at most one early nudge', async () => {
    const { folder, memory, said } = setup();
    folder.plant(SWEEP, '{ not json');

    expect(await memory.read()).toEqual(EMPTY_SWEEP_MEMORY);
    expect(said).toEqual(['the board sweep memory is damaged; starting it again']);
  });
});

describe('the per-project board files when the state under them misbehaves', () => {
  const PROJECT = '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a10' as BoardProjectId;
  const over = (port: Partial<StatePort>) => {
    const files = new BoardFiles(port as StatePort, BOARDS as never);
    return { switches: new BoardSwitchFiles(files) };
  };

  test('a failure that is not damage is passed on as it is, by the switches', async () => {
    const broken = over({
      read: async () => {
        throw new Error('the disk is gone');
      },
    });

    await expect(broken.switches.read(PROJECT)).rejects.toThrow('the disk is gone');
  });
});

describe('the per-project board files over the state folder', () => {
  const PROJECT = '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a10' as BoardProjectId;

  test('a switch is written into one file per project and read back', async () => {
    const files = new BoardFiles(new MemoryStateFolder().port([BOARDS]), BOARDS as never);
    const switches = new BoardSwitchFiles(files);

    expect(await switches.read(PROJECT)).toBeNull();
    const stored = await switches.set(PROJECT, true, '2026-11-01T12:00:00.000Z');

    expect(stored).toEqual({ projectId: PROJECT, on: true, setBy: 'owner', setAt: '2026-11-01T12:00:00.000Z' });
    expect(await switches.read(PROJECT)).toEqual(stored);
  });

  test('a damaged board file is refused by the switches with their own error and is never overwritten', async () => {
    const folder = new MemoryStateFolder();
    const files = new BoardFiles(folder.port([BOARDS]), BOARDS as never);
    folder.plant(BOARDS as never, '{ not json', PROJECT);

    await expect(new BoardSwitchFiles(files).read(PROJECT)).rejects.toThrow();
    await expect(new BoardSwitchFiles(files).set(PROJECT, true, '2026-11-01T12:00:00.000Z')).rejects.toThrow();
    expect(folder.raw(BOARDS as never, PROJECT)).toBe('{ not json');
  });
});

describe('the lines that wait for a stopped ferret', () => {
  const HELD = file('held-lines');
  const setup = () => {
    const folder = new MemoryStateFolder();
    const { said, diagnostics } = warnings();
    return { folder, said, lines: new HeldLines(folder.port([HELD]), HELD as never, diagnostics) };
  };
  const line = (task: string, version = 1) =>
    ({ task, version, verb: 'approve', line: 'The plan is approved.', sendId: `${task}-${version}` }) as never;

  test('keeps one line for each task, the newest, until it is taken away', async () => {
    const { lines, said } = setup();
    expect(await lines.lines()).toEqual([]);

    expect(await lines.keep('F1' as never, line('F1'))).toBe(true);
    expect(await lines.keep('F2' as never, line('F2'))).toBe(true);
    expect(await lines.keep('F1' as never, line('F1', 2))).toBe(true);
    expect(await lines.lines()).toEqual([line('F2'), line('F1', 2)]);

    expect(await lines.keep('F2' as never, undefined)).toBe(true);
    expect(await lines.keep('F9' as never, undefined)).toBe(true);
    expect(await lines.lines()).toEqual([line('F1', 2)]);
    expect(said).toEqual([]);
  });

  test('a damaged file gives no line and a warning, keeps nothing new and is not written over', async () => {
    const { folder, lines, said } = setup();
    folder.plant(HELD as never, '{ not json');

    expect(await lines.lines()).toEqual([]);
    expect(said).toEqual(['the lines that wait for a stopped ferret are damaged; each is a note on its task']);
    expect(await lines.keep('F1' as never, line('F1'))).toBe(false);
    expect(await lines.lines()).toEqual([]);
    expect(said).toHaveLength(2);
  });
});

describe('the lines that wait for a lead', () => {
  test('are kept as they came, at most 200, the newest; a damaged file reads as none and is not written over', async () => {
    const NEWS = file('lead-news');
    const folder = new MemoryStateFolder();
    const kept = new LeadNewsStore(folder.port([NEWS]), NEWS as never);
    const line = (at: number) => ({ task: `F${String(at)}`, key: 'merged', line: 'merged.', stage: 'work' }) as never;
    expect(await kept.lines()).toEqual([]);
    await kept.keep(Array.from({ length: 201 }, (_, at) => line(at + 1)));
    expect(await kept.lines()).toHaveLength(200);
    expect((await kept.lines())[0]).toEqual(line(2));

    folder.plant(NEWS as never, '{ not json');
    expect(await kept.lines()).toEqual([]);
    await kept.keep([line(1)]);
    expect(folder.raw(NEWS as never)).toBe('{ not json');
  });
});

describe('what the look at the pull requests keeps', () => {
  const PULLS = file('pulls');
  const NOW_MS = Date.parse('2026-12-29T07:00:00.000Z');
  const store = (folder: MemoryStateFolder) => new PullsStore(folder.port([PULLS]), PULLS as never, () => NOW_MS);

  test('is written only where something changed, and read again after a start', async () => {
    const folder = new MemoryStateFolder();
    const kept = store(folder);
    expect((await kept.read()).began).toBeUndefined();
    await kept.update(before => before);
    expect(folder.raw(PULLS as never)).toBeUndefined();
    await kept.update(before => ({ ...before, began: '2026-12-29T07:00:00.000Z', owed: ['F1' as never] }));
    expect(await store(folder).read()).toMatchObject({ began: '2026-12-29T07:00:00.000Z', owed: ['F1'] });
  });

  test('a damaged file is not written over: the run goes on from memory, and looks since a day ago', async () => {
    const folder = new MemoryStateFolder();
    folder.plant(PULLS as never, '{ not json');
    const kept = store(folder);
    await kept.update(before => ({ ...before, owed: ['F2' as never] }));
    expect(await kept.read()).toMatchObject({ began: '2026-12-28T07:00:00.000Z', owed: ['F2'], waiting: [] });
    await kept.update(before => ({ ...before, owed: [] }));
    expect((await kept.read()).owed).toEqual([]);
    expect(folder.raw(PULLS as never)).toBe('{ not json');
  });

  test('a disk that does not answer is no damaged file: this look ends, and the next one reads what is kept', async () => {
    const folder = new MemoryStateFolder();
    await store(folder).update(before => ({ ...before, began: '2026-12-29T01:00:00.000Z' }));
    const port = folder.port([PULLS]);
    const disk = { answers: false };
    const kept = new PullsStore(
      {
        ...port,
        // As the kernel's port: what can not be read now reads as an absent file, and a write says why it was not made.
        read: async (...given: Parameters<StatePort['read']>) =>
          disk.answers ? await port.read(...given) : { ok: true, value: undefined },
        update: async (...given: Parameters<StatePort['update']>) =>
          disk.answers
            ? await port.update(...given)
            : { ok: false, error: { file: 'pulls.json', reason: 'io', sentence: 'the disk does not answer' } },
      } as unknown as StatePort,
      PULLS as never,
      () => NOW_MS,
    );
    expect(kept.read()).rejects.toThrow('the disk does not answer');
    disk.answers = true;
    expect((await kept.read()).began).toBe('2026-12-29T01:00:00.000Z');
  });
});

describe('since when boards are on by default', () => {
  const DEFAULT_ON = file('default-on');
  const FIRST = '2026-12-28T07:00:00.000Z';
  const LATER = '2026-12-29T07:00:00.000Z';
  const at = (now: string, port: StatePort, diagnostics: { warn: (message: string) => void }) =>
    new DefaultOnSince(port, DEFAULT_ON as never, { now: () => now }, diagnostics);

  test('the first start writes its moment; a later start answers the same and writes nothing', async () => {
    const folder = new MemoryStateFolder();
    const { said, diagnostics } = warnings();
    expect(await at(FIRST, folder.port([DEFAULT_ON]), diagnostics).since()).toBe(FIRST);
    const written = folder.raw(DEFAULT_ON as never);
    expect(JSON.parse(written ?? '')).toEqual({ format: 1, since: FIRST });
    expect(await at(LATER, folder.port([DEFAULT_ON]), diagnostics).since()).toBe(FIRST);
    expect(folder.raw(DEFAULT_ON as never)).toBe(written);
    expect(said).toEqual([]);
  });

  test('a damaged file, or a disk that takes nothing, counts as since this start; it is said once and nothing is overwritten', async () => {
    const folder = new MemoryStateFolder();
    const { said, diagnostics } = warnings();
    folder.plant(DEFAULT_ON as never, '{ not json');
    const damaged = at(LATER, folder.port([DEFAULT_ON]), diagnostics);
    expect([await damaged.since(), await damaged.since()]).toEqual([LATER, LATER]);
    expect(folder.raw(DEFAULT_ON as never)).toBe('{ not json');
    expect(said).toHaveLength(1);

    const real = new MemoryStateFolder().port([DEFAULT_ON]);
    const full = { ...real, update: async () => await Promise.reject(new Error('the disk is full')) } as never;
    expect(await at(LATER, full, diagnostics).since()).toBe(LATER);
    expect(said[1]).toContain('the disk is full');
  });
});

describe('the loop decisions file of an older build', () => {
  const LOOPS = file('loops');
  const AT = '2026-12-24T22:00:00.000Z';
  const NO = { loop: 'no', why: 'easy to undo', by: 'ferret', at: AT } as const;
  const kept = (tasks: Readonly<Record<string, unknown>>) => JSON.stringify({ format: 1, tasks });
  const setup = (on = true) => {
    const folder = new MemoryStateFolder();
    const { said, diagnostics } = warnings();
    const loops = new KernelLoopDecisions(folder.port([LOOPS]), LOOPS as never, () => on, diagnostics);
    return { folder, said, loops };
  };

  test('says the decision it holds, and nothing for a task it does not name', async () => {
    const { loops, folder } = setup();
    expect(await loops.of('F1' as never)).toBeUndefined();
    expect(await loops.withoutLoop('F1' as never)).toBe(false);

    folder.plant(LOOPS as never, kept({ F1: NO }));
    expect(await loops.of('F1' as never)).toEqual(NO);
    expect(await loops.withoutLoop('F1' as never)).toBe(true);

    folder.plant(LOOPS as never, kept({ F1: { ...NO, loop: 'yes' } }));
    expect((await loops.of('F1' as never)) as { loop: string }).toMatchObject({ loop: 'yes' });
    expect(await loops.withoutLoop('F1' as never)).toBe(false);
  });

  test('reads a damaged file as unreadable and warns, never as "no loop"', async () => {
    const { loops, folder, said } = setup();
    folder.plant(LOOPS as never, '{ not json');

    expect(await loops.of('F1' as never)).toBe('unreadable');
    expect(await loops.withoutLoop('F1' as never)).toBe(false);
    expect(said.length).toBe(2);
    expect(folder.raw(LOOPS as never)).toBe('{ not json');
  });

  test('a review mark standing answers no-loop for a task decided no, and asks for a review as before for the rest', async () => {
    const REVIEWS = file('reviews');
    const folder = new MemoryStateFolder();
    const { diagnostics } = warnings();
    const loops = new KernelLoopDecisions(folder.port([LOOPS]), LOOPS as never, () => true, diagnostics);
    const marks = new KernelReviewMarks(
      folder.port([REVIEWS]),
      REVIEWS as never,
      () => true,
      async () => undefined,
      diagnostics,
      undefined,
      loops,
    );
    folder.plant(LOOPS as never, kept({ F1: NO, F2: { ...NO, loop: 'yes' } }));

    expect(await marks.standing('F1' as never)).toEqual({ kind: 'no-loop' });
    expect(await marks.standing('F2' as never)).toEqual({ kind: 'none' });
    expect(await marks.standing('F3' as never)).toEqual({ kind: 'none' });
    folder.plant(LOOPS as never, '{ not json');
    expect(await marks.standing('F1' as never)).toEqual({ kind: 'none' });
  });

  test('a task decided no answers no-loop, each file is read once, and damaged marks change nothing for it', async () => {
    const REVIEWS = file('reviews');
    const folder = new MemoryStateFolder();
    const { said, diagnostics } = warnings();
    const port = folder.port([LOOPS, REVIEWS]);
    const reads: string[] = [];
    const counted = {
      ...port,
      read: async (each: { readonly path: string }) => {
        reads.push(each.path);
        return await port.read(each as never);
      },
    } as never;
    const loops = new KernelLoopDecisions(counted, LOOPS as never, () => true, diagnostics);
    const marks = new KernelReviewMarks(
      counted,
      REVIEWS as never,
      () => true,
      async () => undefined,
      diagnostics,
      undefined,
      loops,
    );
    folder.plant(LOOPS as never, kept({ F1: NO }));
    reads.length = 0;

    const look = await marks.snapshot();
    expect(await look.standing('F1' as never)).toEqual({ kind: 'no-loop' });
    expect(await look.standing('F2' as never)).toEqual({ kind: 'none' });
    expect(await look.standing('F3' as never)).toEqual({ kind: 'none' });
    expect(reads.sort()).toEqual(['loops.json', 'reviews.json']);

    folder.plant(REVIEWS as never, '{ not json');
    const damaged = await marks.snapshot();
    expect(await damaged.standing('F1' as never)).toEqual({ kind: 'no-loop' });
    expect(await damaged.standing('F2' as never)).toEqual({ kind: 'unreadable' });
    expect(said).toHaveLength(1);
  });
});

describe('the review marks file', () => {
  const REVIEWS = file('reviews');
  const SHA = 'c'.repeat(40);
  const AT = '2026-12-24T22:00:00.000Z';
  const task = (id: string, dropped = false) =>
    ({ id, dropped: dropped ? { at: AT } : null }) as unknown as import('../../../contract/index.ts').Task;
  const setup = (options: { on?: boolean; tasks?: Record<string, ReturnType<typeof task>> } = {}) => {
    const folder = new MemoryStateFolder();
    const { said, diagnostics } = warnings();
    const marks = new KernelReviewMarks(
      folder.port([REVIEWS]),
      REVIEWS as never,
      () => options.on ?? true,
      async id => options.tasks?.[id],
      diagnostics,
    );
    return { folder, said, marks };
  };

  test('says none before any pass, then the version a pass was marked for; a newer version replaces, an older one never does', async () => {
    const { marks } = setup({ tasks: { F1: task('F1') } });
    expect(await marks.standing('F1' as never)).toEqual({ kind: 'none' });

    await marks.mark('F1' as never, { specVersion: 2, sha: SHA, at: AT });
    await marks.mark('F1' as never, { specVersion: 1, sha: SHA, at: AT });
    expect(await marks.standing('F1' as never)).toEqual({ kind: 'passed', specVersion: 2 });

    await marks.mark('F1' as never, { specVersion: 3, sha: SHA, at: AT });
    expect(await marks.standing('F1' as never)).toEqual({ kind: 'passed', specVersion: 3 });
  });

  test('after a step back only a younger pass counts, and a new pass of the same version takes its place', async () => {
    const { marks } = setup({ tasks: { F1: task('F1') } });
    const later = '2027-01-01T00:00:00.000Z';
    const since = (at: string): boolean => at > AT;
    await marks.mark('F1' as never, { specVersion: 2, sha: SHA, at: AT });
    expect(await marks.standing('F1' as never, 2, since)).toEqual({ kind: 'none' });
    // The same commit read twice is the same pass: it keeps its first time.
    await marks.mark('F1' as never, { specVersion: 2, sha: SHA, at: later });
    expect(await marks.standing('F1' as never, 2, since)).toEqual({ kind: 'none' });
    await marks.mark('F1' as never, { specVersion: 2, sha: 'e'.repeat(40), at: later });
    expect(await marks.standing('F1' as never, 2, since)).toMatchObject({ kind: 'passed', specVersion: 2 });
  });

  test('adds why no review can run only when whoever knows says so, and never guesses when it fails', async () => {
    const folder = new MemoryStateFolder();
    const { diagnostics } = warnings();
    const asked = (answer: () => Promise<'no-git' | undefined>) =>
      new KernelReviewMarks(
        folder.port([REVIEWS]),
        REVIEWS as never,
        () => true,
        async () => undefined,
        diagnostics,
        answer,
      );

    expect(await asked(async () => 'no-git').standing('F1' as never)).toEqual({ kind: 'none', noRounds: 'no-git' });
    expect(await asked(async () => undefined).standing('F1' as never)).toEqual({ kind: 'none' });
    expect(await asked(async () => Promise.reject(new Error('down'))).standing('F1' as never)).toEqual({
      kind: 'none',
    });
  });

  test('a pass for an older spec version is no pass for the one that stands: the reason is asked then', async () => {
    const folder = new MemoryStateFolder();
    const { diagnostics } = warnings();
    const marks = new KernelReviewMarks(
      folder.port([REVIEWS]),
      REVIEWS as never,
      () => true,
      async id => task(id),
      diagnostics,
      async () => 'no-git',
    );
    await marks.mark('F1' as never, { specVersion: 1, sha: SHA, at: AT });

    expect(await marks.standing('F1' as never, 1)).toEqual({ kind: 'passed', specVersion: 1 });
    expect(await marks.standing('F1' as never, 2)).toEqual({ kind: 'none', noRounds: 'no-git' });
  });

  test('a mark whose file cannot be written warns and throws: the pass is not kept, and nothing says it was', async () => {
    const folder = new MemoryStateFolder();
    const { said, diagnostics } = warnings();
    const real = folder.port([REVIEWS]);
    const unwritable = { ...real, update: async () => ({ ok: false as const, error: new Error('disk full') }) };
    const marks = new KernelReviewMarks(
      unwritable as never,
      REVIEWS as never,
      () => true,
      async id => task(id),
      diagnostics,
    );

    await expect(marks.mark('F1' as never, { specVersion: 1, sha: SHA, at: AT })).rejects.toThrow(
      'the board review marks cannot be written',
    );
    expect(said.length).toBe(1);
    expect(folder.files.size).toBe(0);
  });

  test('says off while Loops is off, whatever the file holds', async () => {
    const { marks, folder } = setup({ on: false });
    expect(await marks.standing('F1' as never)).toEqual({ kind: 'off' });
    expect(folder.files.size).toBe(0);
  });

  test('reads a damaged file as unreadable and warns, never as a pass or as none', async () => {
    const { marks, folder, said } = setup();
    folder.plant(REVIEWS as never, '{ not json');

    expect(await marks.standing('F1' as never)).toEqual({ kind: 'unreadable' });
    expect(said.length).toBe(1);
    expect(folder.raw(REVIEWS as never)).toBe('{ not json');
  });

  test('a snapshot answers for every task from one read: the same answers as standing', async () => {
    const { marks } = setup({ tasks: { F1: task('F1') } });
    await marks.mark('F1' as never, { specVersion: 2, sha: SHA, at: AT });

    const snapshot = await marks.snapshot();
    expect(await snapshot.standing('F1' as never)).toEqual({ kind: 'passed', specVersion: 2 });
    expect(await snapshot.standing('F1' as never, 3)).toEqual({ kind: 'none' });
    expect(await snapshot.standing('F2' as never)).toEqual({ kind: 'none' });
  });

  test('a snapshot of a missing file says none for every task, and a snapshot while Loops is off says off', async () => {
    expect(await (await setup().marks.snapshot()).standing('F1' as never)).toEqual({ kind: 'none' });
    expect(await (await setup({ on: false }).marks.snapshot()).standing('F1' as never)).toEqual({ kind: 'off' });
  });

  test('a snapshot of a damaged file says unreadable for every task and warns ONCE, however many are asked', async () => {
    const { marks, folder, said } = setup();
    folder.plant(REVIEWS as never, '{ not json');

    const snapshot = await marks.snapshot();
    expect(await snapshot.standing('F1' as never)).toEqual({ kind: 'unreadable' });
    expect(await snapshot.standing('F2' as never)).toEqual({ kind: 'unreadable' });
    expect(said.length).toBe(1);
  });

  test.each([
    ['F12', 'feature'],
    ['B12', 'bug'],
    ['I12', 'infra'],
    ['C12', 'chore'],
  ] as const)(
    'keeps the pass of %s, a %s, also while it waits, and its lead moves it when the wait is over',
    async (id, kind) => {
      const { marks } = setup();
      const blocker = boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
      const waiting = boardTask({
        id,
        kind,
        owner: 'lead',
        assignee: 'lead',
        work: { kind: 'make', stage: 'work', triage: triage(), spec: APPROVED_SPEC },
        dependsOn: [{ task: { id: 'F1' }, until: 'build-after' }],
      });
      const world = workWorld([blocker, waiting]);
      // The real file behind the world's own marks.
      world.reviews.standing = async (task, stands) => await marks.standing(task, stands);
      world.reviews.mark = async (task, mark) => await marks.mark(task, mark);

      await world.rounds.passed(id as TaskId, { sha: SHA, specVersion: 1 });
      expect(world.store.cards.get(id as TaskId)?.work.stage).toBe('work');
      expect(await marks.standing(id as TaskId, 1)).toEqual({ kind: 'passed', specVersion: 1 });

      const held = world.store.cards.get(id as TaskId);
      if (held === undefined) throw new Error('the task is gone');
      world.store.cards.set(id as TaskId, { ...held, dependsOn: [] });
      await world.work.move(id as TaskId, { stage: 'built' }, { kind: 'ferret', ferret: 'lead' });
      expect(world.store.cards.get(id as TaskId)?.work.stage).toBe('built');
    },
  );

  test('a mark leaves the rows of dropped and gone tasks behind', async () => {
    const { marks } = setup({ tasks: { F1: task('F1'), F2: task('F2', true) } });
    await marks.mark('F1' as never, { specVersion: 1, sha: SHA, at: AT });
    await marks.mark('F2' as never, { specVersion: 1, sha: SHA, at: AT });
    await marks.mark('F3' as never, { specVersion: 1, sha: SHA, at: AT });

    expect(await marks.standing('F1' as never)).toEqual({ kind: 'passed', specVersion: 1 });
    expect(await marks.standing('F2' as never)).toEqual({ kind: 'none' });
    expect(await marks.standing('F3' as never)).toEqual({ kind: 'passed', specVersion: 1 });
  });
});
