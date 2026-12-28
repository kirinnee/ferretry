import { describe, expect, it } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import { withEvent } from '../../../daemon/lib/board/index.ts';
import { pathTouches } from '../../../daemon/lib/work/never-small.ts';
import {
  askedNote,
  isOutgrown,
  sizeOf,
  stillTinyWords,
  TINY_FILES,
  TINY_FILES_LINES,
  TINY_LINES,
} from '../../../daemon/lib/work/outgrown.ts';
import { OutgrownService } from '../../../daemon/lib/work/outgrown-service.ts';
import { type LooseDone, looseDone } from '../../../daemon/lib/work/loose-done.ts';
import type { OwnItem } from '../../../daemon/lib/work/job-result.ts';
import { quickRecord } from '../../../daemon/lib/work/quick-path.ts';
import type { ChangedFile, RealChange } from '../../../daemon/lib/work/real-change.ts';
import { NOW } from '../../support/board.ts';
import { APPROVED_SPEC, workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const F1 = 'F1' as TaskId;
const files = (sizes: Readonly<Record<string, number>>): readonly ChangedFile[] =>
  Object.entries(sizes).map(([path, lines]) => ({ path, lines }));
const changed = (
  committed: Readonly<Record<string, number>>,
  loose: Readonly<Record<string, number>> = {},
): RealChange => ({
  ...{ kind: 'read', commits: Object.keys(committed).length === 0 ? [] : ['a'.repeat(40)], files: files(committed) },
  ...{ uncommitted: Object.keys(loose), loose: files(loose), others: [] },
});
const asked = (change: RealChange): boolean => {
  const size = sizeOf(change);
  return size !== undefined && isOutgrown(size);
};

describe('where tiny ends', () => {
  it.each([
    ['a typo', changed({}, { 'src/list.ts': 2 })],
    ['a small feature with its test', changed({}, { 'src/list.ts': 2, 'tests/list.test.ts': 1 })],
    ['"then fix it"', changed({ 'src/page.ts': 6 })],
    ['the opening hours in the README', changed({}, { 'README.md': 4 })],
  ])('should leave %s alone, as it really was', (_name, change) => {
    expect(asked(change)).toBe(false);
  });

  it('should ask about the page that got sixteen workers: 2 files and 21 lines, not committed', () => {
    expect(asked(changed({}, { 'src/list.ts': 9, 'src/server.ts': 12, 'tests/list.test.ts': 8 }))).toBe(true);
  });

  it('should be over the line only past each number, and the files only together with their lines', () => {
    const lines = (count: number): RealChange => changed({ 'src/a.ts': count });
    expect([asked(lines(TINY_LINES)), asked(lines(TINY_LINES + 1))]).toEqual([false, true]);
    const two = (count: number): RealChange => changed({ 'src/a.ts': count - 1 }, { 'src/b.ts': 1 });
    expect([asked(two(TINY_FILES_LINES)), asked(two(TINY_FILES_LINES + 1))]).toEqual([false, true]);
    expect(asked(changed({ 'src/a.ts': TINY_FILES_LINES + 1 }))).toBe(false);
    expect(TINY_FILES).toBe(1);
  });

  it('should not count tests, lock files and made files, and count a file once whether committed or not', () => {
    const size = sizeOf(
      changed(
        { 'src/a.ts': 3, 'bun.lock': 900, 'go.sum': 40, 'dist/app.js': 4000, 'src/api.gen.ts': 700 },
        { 'src/a.ts': 2, 'src/a.test.ts': 300, 'tests/fixtures/big.json': 999, 'src/__snapshots__/a.snap': 80 },
      ),
    );
    expect(size).toEqual({ files: [{ path: 'src/a.ts', lines: 5 }], lines: 5 });
  });

  it.each([
    ['src/auth/login.ts', 'the sign-in'],
    ['src/billing/invoice.ts', 'money'],
    ['.github/workflows/release.yml', 'going live'],
    ['db/migrations/004.sql', 'how data is stored'],
  ] as const)('should ask about %s whatever its size, for it touches %s', (path, what) => {
    expect(pathTouches(path)).toBe(what);
    expect(asked(changed({ [path]: 1 }))).toBe(true);
  });

  it('should not ask about how a sign-in page looks or is tested, nor about a script beside the project', () => {
    for (const path of ['src/login.css', 'docs/payments.md', 'tests/login.test.ts', 'scripts/build.sh'])
      expect([path, asked(changed({ [path]: 1 }))]).toEqual([path, false]);
  });
});

/** `lead`'s own tiny task at work; `by`: who triaged it. */
const tiny = (work: Partial<Task['work']> = {}, by: 'ferret' | 'owner' = 'ferret'): Task => {
  const task = workTask(
    { kind: 'make', stage: 'work', triage: { ...triage({ size: 'tiny' }), quick: true }, ...work },
    { id: F1, owner: 'lead', assignee: 'lead' },
  );
  const actor =
    by === 'owner' ? ({ kind: 'owner' } as const) : ({ kind: 'ferret', name: 'Lead', ferret: 'lead' } as const);
  const triaged = { type: 'triaged', kind: 'make', size: 'tiny', risk: 'low', route: 'spec', made: [], lane: 'doing' };
  return withEvent(task, triaged as never, { now: NOW, actor });
};

describe('the words of the question', () => {
  const words = (change: RealChange, loops = false, work: Partial<Task['work']> = {}, ends = true): string =>
    stillTinyWords(tiny(work), sizeOf(change) as NonNullable<ReturnType<typeof sizeOf>>, { loops, ends });

  it('should say the numbers, ask, and hold both commands', () => {
    expect(words(changed({}, { 'src/list.ts': 9, 'src/server.ts': 12 }))).toBe(
      'You called &F1 tiny. Since then git counts 2 files and 21 lines in your folder, without tests, edits of others there too (src/list.ts, src/server.ts). Is it still the change you triaged? Then say done again: `fy task stage F1 done --reason "still the change I triaged"`. Larger, or done another way than you meant? Triage it again and it gets its plan: `fy task triage F1 --kind make --size small --risk low`. What you changed stays. You are asked this once.',
    );
  });
  it('should never tell its ferret to say done of what is not about to end', () => {
    const plain = words(changed({}, { 'src/list.ts': 9, 'src/server.ts': 12 }), false, {}, false);
    const sharp = words(changed({ 'src/auth/login.ts': 1 }), false, {}, false);
    expect(plain).toContain(
      'Is it still the change you triaged? Then say so: `fy task note F1 "still the change I triaged"`. That ends nothing yet. Larger, or',
    );
    expect(sharp).toContain(
      'Does it change who gets in? If not, say so: `fy task note F1 "still the change I triaged"`.',
    );
    for (const each of [plain, sharp]) expect(each).not.toContain('task stage');
  });
  it('should ask the sharper question about the sign-in, money and going live', () => {
    expect(words(changed({ 'src/auth/login.ts': 1 }), true)).toBe(
      'You called &F1 tiny. Since then git counts 1 file and 1 line in your folder, without tests, edits of others there too (src/auth/login.ts). It touches the sign-in (src/auth/login.ts). Does it change who gets in? If not, say done again: `fy task stage F1 done --reason "still the change I triaged"`. If it does, or it is larger than you meant: triage it again and it gets its plan: `fy task triage F1 --kind make --size small --risk medium --loop <yes|no> --loop-why "<one line>"`. What you changed stays. You are asked this once.',
    );
    expect(words(changed({ 'src/refund.ts': 1 }))).toContain('Does it change what somebody pays or gets?');
    expect(words(changed({ 'infra/main.tf': 1 }))).toContain('Does it change what goes live, or how?');
  });
  it('should ask about a whole file that is deleted, whatever its size, and not about a test or a made one', () => {
    const deleted = (path: string): RealChange => ({
      ...(changed({}, { [path]: 4 }) as Extract<RealChange, { kind: 'read' }>),
      gone: [path],
    });
    expect(asked(deleted('src/old.ts'))).toBe(true);
    expect([asked(deleted('src/old.test.ts')), asked(deleted('dist/old.js'))]).toEqual([false, false]);
    expect(words(deleted('src/old.ts'))).toContain(
      'It deletes whole files (src/old.ts). Does it take away something that somebody keeps or still uses? If not, say done again:',
    );
    expect(askedNote(sizeOf(deleted('src/old.ts')) as NonNullable<ReturnType<typeof sizeOf>>)).toEndWith(
      '(src/old.ts); it deletes whole files',
    );
  });
  it('should ask the ordinary one about stored data, and name it', () => {
    const said = words(changed({ 'src/store/rows.ts': 1 }), true, { kind: 'act' });
    expect(said).toContain('It touches how data is stored (src/store/rows.ts). Is it still the change you triaged?');
    expect(said).toContain('`fy task triage F1 --kind act --size small --risk low`');
  });
});

const rig = (task: Task | undefined, change: RealChange | Error) => {
  const world = {
    task,
    change,
    notes: [] as string[],
    warned: [] as string[],
    counted: 0,
    noteFails: false,
    held: undefined as LooseDone | Error | undefined,
  };
  const service = new OutgrownService({
    get: async () => world.task,
    count: async () => {
      world.counted += 1;
      if (world.change instanceof Error) throw world.change;
      return world.change;
    },
    note: async (_id, text) => {
      if (world.noteFails) throw new Error('the board is busy');
      world.notes.push(text);
      if (world.task !== undefined)
        world.task = withEvent(world.task, { type: 'note', text }, { now: NOW, actor: { kind: 'daemon' } });
    },
    loose: async () => {
      if (world.held instanceof Error) throw world.held;
      return world.held;
    },
    loops: () => false,
    warn: message => void world.warned.push(message),
  });
  return { world, service };
};
const WORKERS = changed({}, { 'src/list.ts': 9, 'src/server.ts': 12 });

describe('the question, once', () => {
  it('should be asked with its numbers in the story, and never again', async () => {
    const { world, service } = rig(tiny(), WORKERS);

    const question = await service.question(F1, true);

    expect(question?.task.owner).toBe('lead');
    expect(question?.words).toContain('git counts 2 files and 21 lines');
    expect(world.notes).toEqual([
      'asked its ferret whether it is still tiny: 2 files and 21 lines without tests (src/list.ts, src/server.ts)',
    ]);
    world.change = changed({ 'src/list.ts': 900 });
    expect(await service.question(F1, true)).toBeUndefined();
    expect(world.counted).toBe(1);
  });

  it('should be asked at the done of a task that waits for a slot too, and not between two turns of it', async () => {
    const { world, service } = rig(tiny({ stage: 'stalled', resumeTo: 'work' }), WORKERS);

    expect(await service.question(F1, false)).toBeUndefined();
    expect(world.notes).toEqual([]);
    expect((await service.question(F1, true))?.words).toContain('git counts 2 files and 21 lines');
  });

  it('should be asked again of nobody because a ferret wrote the same words', async () => {
    const note = askedNote(sizeOf(WORKERS) as NonNullable<ReturnType<typeof sizeOf>>);
    const copied = withEvent(
      tiny(),
      { type: 'note', text: note },
      { now: NOW, actor: { kind: 'ferret', name: 'Lead', ferret: 'lead' } },
    );
    expect(await rig(copied, WORKERS).service.question(F1, true)).toBeDefined();
  });

  it('should say "not counted", never "0 files", and ask nothing when git cannot say', async () => {
    const { world, service } = rig(tiny(), { kind: 'unread', lacks: 'git', why: 'the folder has no git' });
    expect(await service.question(F1, false)).toBeUndefined();
    expect(world.notes).toEqual([]);
    expect(await service.question(F1, true)).toBeUndefined();
    expect(await service.question(F1, true)).toBeUndefined();
    expect(world.notes).toEqual([
      'whether it is still tiny was not asked, for its change was not counted: the folder has no git',
    ]);
    const slow = rig(tiny(), { kind: 'later', why: 'git took too long' });
    expect(await slow.service.question(F1, true)).toBeUndefined();
    expect(slow.world.notes).toEqual([
      'whether it is still tiny was not asked, for its change was not counted: git took too long',
    ]);
  });

  it.each([
    ['one the owner sized himself', tiny({}, 'owner')],
    ['one with the owner’s yes to its plan', tiny({ spec: APPROVED_SPEC })],
    ['a part of a triaged task', tiny({ triage: quickRecord('make'), origin: { kind: 'part', of: 'F9' as TaskId } })],
    ['a Discovery', tiny({ kind: 'find-out' })],
    ['a small one, which has a plan', tiny({ triage: triage() })],
    ['one that is built', tiny({ stage: 'built' })],
    ['one that is gone', undefined],
  ])('should never be asked about %s', async (_name, task) => {
    const { world, service } = rig(task, WORKERS);
    expect(await service.question(F1, true)).toBeUndefined();
    expect([world.counted, world.notes]).toEqual([0, []]);
  });

  it('should stay unasked, and hold nobody, when the look or its line in the story fails', async () => {
    const broken = rig(tiny(), new Error('no such folder'));
    expect(await broken.service.question(F1, true)).toBeUndefined();
    expect(broken.world.warned).toEqual(['whether &F1 is still tiny was not looked at: Error: no such folder']);
    const unwritten = rig(tiny(), WORKERS);
    unwritten.world.noteFails = true;
    expect(await unwritten.service.question(F1, true)).toBeUndefined();
    expect(unwritten.world.warned).toHaveLength(1);
  });
});

describe('done said again while the owner is still asked what to do with the change', () => {
  const his = (): Task => ({ ...tiny(), askedBy: 'person', parent: null }) as Task;
  const asking = async (held: LooseDone | Error | undefined, task = his()) => {
    const its = rig(task, WORKERS);
    its.world.held = held;
    const question = await its.service.question(F1, true);
    return { ...its, question };
  };

  it('should only be its answer: the task ends after his press', async () => {
    const { service, question } = await asking({ item: 'A5', why: 'waits' });
    expect(question?.words).toContain('fy task note F1');
    expect(await service.heard(F1)).toMatchObject({
      quiet: true,
      words:
        'Heard: &F1 is still the change you triaged. Its change is not committed, and ^A5 still waits for the owner. &F1 ends by itself after their press: nothing more to do now.',
    });
  });
  it('should be its answer too while the task waits for a slot', async () => {
    const task = his();
    const waits: Task = { ...task, work: { ...task.work, stage: 'stalled', resumeTo: 'work' } };
    const { service } = await asking({ item: 'A5', why: 'waits' }, waits);
    expect((await service.heard(F1))?.quiet).toBe(true);
  });
  it('should be told to commit when he said so and nothing is committed', async () => {
    const { service } = await asking({ item: 'A5', why: 'commit' });
    const heard = await service.heard(F1);
    expect(heard?.quiet).toBeUndefined();
    expect(heard?.words).toBe(
      'The owner said to commit it (^A5), and nothing is committed yet: commit the change, then say done again.',
    );
  });
  it('should go through with no such item, for a task nobody was asked about, and when that cannot be read', async () => {
    const free = await asking(undefined);
    expect(free.question?.words).toContain('fy task stage F1 done');
    expect(await free.service.heard(F1)).toBeUndefined();
    const never = rig(his(), WORKERS);
    never.world.held = { item: 'A5', why: 'waits' };
    expect(await never.service.heard(F1)).toBeUndefined();
    const unread = await asking(undefined);
    unread.world.held = new Error('asks is busy');
    expect(await unread.service.heard(F1)).toBeUndefined();
    expect(unread.world.warned).toHaveLength(1);
  });
});

describe('what still holds a finished tiny task of which the change is loose', () => {
  const item = (over: Partial<OwnItem> = {}): OwnItem => ({
    ...{
      id: 'A5',
      words: '',
      offersCommit: true,
      tasks: ['F1'],
      at: '2099-01-01T00:00:00.000Z',
      open: true,
      gotIt: false,
    },
    ...over,
  });
  const loose = changed({}, { 'src/a.ts': 1 });
  const held = (over: Partial<OwnItem>, change: RealChange = loose, alone = true) =>
    looseDone(tiny(), [item(over)], alone, change)?.why;

  it('should be his open item about it, and his "Commit it" that is not done yet', () => {
    expect(looseDone(tiny(), [item()], true, loose)).toEqual({ item: 'A5', why: 'waits' });
    expect(held({ open: false, answered: 'commit' })).toBe('commit');
    expect(held({ tasks: [] })).toBe('waits');
  });
  it('should be nothing once he left it there, and for an item that asks nothing or is about something else', () => {
    expect(held({ open: false, answered: 'left' })).toBeUndefined();
    expect(held({ open: true, answered: 'left' })).toBeUndefined();
    expect(held({ gotIt: true })).toBeUndefined();
    expect(held({ tasks: ['F2'] })).toBeUndefined();
    expect(held({ tasks: [] }, loose, false)).toBeUndefined();
    expect(held({ tasks: [], at: '2000-01-01T00:00:00.000Z' })).toBeUndefined();
    expect(looseDone(tiny(), [], true, loose)).toBeUndefined();
  });
  it('should go by his newest word alone, in whatever order the items come', () => {
    const [old, newer] = ['2099-01-01T00:00:00.000Z', '2099-01-02T00:00:00.000Z'];
    const pressed = item({ id: 'A5', at: old, open: false, answered: 'commit' });
    const last = (over: Partial<OwnItem>) => {
      const nine = item({ id: 'A9', at: newer, ...over });
      const both = [looseDone(tiny(), [nine, pressed], true, loose), looseDone(tiny(), [pressed, nine], true, loose)];
      expect(both[0]).toEqual(both[1]);
      return both[0];
    };
    expect(last({ open: false, answered: 'left' })).toBeUndefined();
    expect(last({})).toEqual({ item: 'A9', why: 'waits' });
    // One that was put away unanswered, or only wants to be read, says nothing: his "Commit it" stands.
    expect(last({ open: false })).toEqual({ item: 'A5', why: 'commit' });
    expect(last({ gotIt: true })).toEqual({ item: 'A5', why: 'commit' });
  });
  it('should be nothing while a pull request of it is open: the loose files are not its own', () => {
    const why = (state: string) => {
      const pr = { url: 'https://github.com/acme/shop/pull/7', number: 7, repo: 'acme/shop', state, mergedAt: null };
      const withPr = { ...tiny(), links: { ...tiny().links, prs: [pr] } } as unknown as Task;
      return looseDone(withPr, [item({ open: false, answered: 'commit' })], true, loose)?.why;
    };
    expect([why('open'), why('closed')]).toEqual([undefined, 'commit']);
  });
  it('should be nothing once it is committed, and when git cannot say', () => {
    expect(held({}, changed({ 'src/a.ts': 1 }))).toBeUndefined();
    expect(held({}, { kind: 'cannot-say', why: 'the folder has no git' } as never)).toBeUndefined();
  });
});
