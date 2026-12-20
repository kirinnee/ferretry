import { describe, expect, test } from 'bun:test';
import { NO_FACTS, type PrLink, type Task, workSpecOf } from '../../../contract/index.ts';
import { type WorkTrainsReport, WorkTrainsReportSchema } from '../../../contract/work-trains.ts';
import { WorkTrainsRead } from '../../../daemon/lib/work/trains-read.ts';
import { FakeLanes, lanes, MACHINE, MemoryBoardStore, NOW, OTHER_PROJECT, PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const AT = '2026-12-20T10:00:00.000Z';
const BUILT_CHECK_ASKS = '# Make spec\n\n## Built check\n\nmerged green\n';
const BUILT_CHECK_ASKS_MORE = '# Make spec\n\n## Built check\n\nQA signs off\n';

const link = (n: number, over: Partial<PrLink> = {}, repo = 'o/r'): PrLink => ({
  url: `https://github.com/${repo}/pull/${String(n)}`,
  number: n,
  repo,
  state: 'open',
  draft: false,
  checks: 'passing',
  checksRevision: 'b'.repeat(40),
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: AT,
  ...over,
});
const mergedLink = (n: number, repo = 'o/r'): PrLink =>
  link(n, { state: 'merged', mergedAt: AT, mergeSha: 'a'.repeat(40) }, repo);
const links = (branch: string | null, ...prs: PrLink[]): Task['links'] => ({ prs, branch, commits: [], docs: [] });
type Stage = 'spec' | 'plans' | 'work' | 'built' | 'triage';
const task = (id: string, stage: Stage, over: Partial<Task> = {}): Task =>
  workTask(
    { stage: stage as never, triage: triage(), discovery: { outcome: null, assumptions: [] } },
    { id, laneId: 'implement', ...over },
  );
/** A shaped task being made, with a finished PR whose checks pass on a head. */
const ready = (id: string, n: number, over: Partial<Task> = {}): Task =>
  task(id, 'work', { links: links(null, link(n)), ...over });
const specOf = (base: Task, markdown: string): Task => ({
  ...base,
  work: { ...(base.work as NonNullable<Task['work']>), spec: workSpecOf({ version: 1, markdown }) },
});
const waitOn = (id: string, until = 'shipped', over: object = {}): Task['dependsOn'][number] =>
  ({ task: { id }, until, ...over }) as Task['dependsOn'][number];

interface Options {
  readonly cap?: number;
  readonly orders?: ReadonlyMap<string, readonly string[]>;
  readonly unreadable?: readonly string[];
  readonly noLanes?: boolean;
}
const read = async (tasks: readonly Task[], options: Options = {}): Promise<WorkTrainsReport> => {
  const store = new MemoryBoardStore(
    tasks,
    (options.unreadable ?? []).map(id => ({ id, reason: 'damaged' })),
  );
  const sets = options.noLanes === true ? new Map() : undefined;
  const source = new FakeLanes(sets, new Map(), options.orders);
  return await new WorkTrainsRead(
    { store, lanes: source, machineId: () => MACHINE, now: () => AT },
    options.cap,
  ).read();
};
const prsOn = (report: WorkTrainsReport) => report.trains.map(train => train.prs.map(each => each.pr));
const heldWhy = (report: WorkTrainsReport) => report.held.map(each => [each.pr, each.why] as const);

describe('the board reads the same PR the same way (r1 probes)', () => {
  test('two tasks on one green PR with a build-after on a task still in spec: one PR, held, once', async () => {
    const report = await read([
      ready('F1', 1, { files: ['a.ts'] }),
      ready('F2', 1, { files: ['b.ts'], dependsOn: [waitOn('F9')] }),
      task('F9', 'spec'),
    ]);
    expect(report.trains).toEqual([]);
    expect(heldWhy(report)).toEqual([
      ['o/r#1', { kind: 'waits', waits: [{ task: 'F2', on: 'F9', until: 'shipped' }], repoWaits: [] }],
    ]);
  });

  test('13 tasks on one green PR are one PR on one train', async () => {
    const tasks = Array.from({ length: 13 }, (_, at) =>
      ready(`F${String(at + 1)}`, 1, { files: [`f${String(at)}.ts`] }),
    );
    const report = await read(tasks);
    expect(prsOn(report)).toEqual([['o/r#1']]);
    expect(report.trains[0]?.tasks).toHaveLength(13);
    expect(report.held).toEqual([]);
  });

  test('a release-after across separate PRs holds the waiter, before and after the other PR merged', async () => {
    const waiter = ready('F1', 1, { dependsOn: [waitOn('F2', 'release-after')] });
    const before = await read([waiter, ready('F2', 2)]);
    expect(prsOn(before)).toEqual([['o/r#2']]);
    expect(heldWhy(before)).toEqual([
      ['o/r#1', { kind: 'waits', waits: [{ task: 'F1', on: 'F2', until: 'release-after' }], repoWaits: [] }],
    ]);
    const merged = task('F2', 'built', { links: links(null, mergedLink(2)) });
    const after = await read([waiter, merged]);
    expect(after.trains).toEqual([]);
    expect(after.held.map(each => each.pr)).toEqual(['o/r#1']);
  });

  test('a stack rides after its base whether or not the keeper has written its row', async () => {
    const upper = (over: Partial<Task> = {}): Task =>
      specOf(ready('F1', 1, over), '# Make spec\n\n## Repos\n\no/r into base\n');
    const lower = ready('F2', 2, { links: links('base', link(2)) });
    expect(prsOn(await read([upper(), lower]))).toEqual([['o/r#2', 'o/r#1']]);
    const row = {
      task: { id: 'F2' },
      until: 'stack-after',
      freedBy: 'merged',
      note: 'stack: the spec names the branch of the task below',
    };
    expect(prsOn(await read([upper({ dependsOn: [row as never] }), lower]))).toEqual([['o/r#2', 'o/r#1']]);
  });

  test('a legacy blocker is read through the real lane set of its project: active holds the wait, closed frees it', async () => {
    const legacy = (laneId: string): Task => ({ ...workTask({}, { id: 'F2', laneId }), work: undefined }) as Task;
    const waiter = ready('F1', 1, { dependsOn: [waitOn('F2')] });
    expect(heldWhy(await read([waiter, legacy('implement')])).map(([, why]) => why.kind)).toEqual(['waits']);
    expect(prsOn(await read([waiter, legacy('merged')]))).toEqual([['o/r#1']]);
  });

  test('13 tasks that claim one file, each on its own PR, are a unit over the cap of 12: all held, none let through', async () => {
    const tasks = Array.from({ length: 13 }, (_, at) => ready(`F${String(at + 1)}`, at + 1, { files: ['shared.ts'] }));
    const report = await read(tasks, { cap: 12 });
    expect(report.trains).toEqual([]);
    expect(report.held).toHaveLength(13);
    expect(report.held.every(each => each.why.kind === 'oversize' && each.why.size === 13 && each.why.cap === 12)).toBe(
      true,
    );
    const fits = await read(tasks.slice(0, 12), { cap: 12 });
    expect(fits.held.some(each => each.why.kind === 'oversize')).toBe(false);
    expect(prsOn(fits)).toEqual([['o/r#1']]);
  });
});

describe('r2 probe 1: the gate is asked for each PR, never for the group', () => {
  test('two PRs with a PR-free parent in common keep their own gate waits', async () => {
    const parent = task('F10', 'plans');
    const one = ready('F1', 1, { parent: { id: 'F10' } as never, dependsOn: [waitOn('F2', 'release-after')] });
    const two = ready('F2', 2, { parent: { id: 'F10' } as never });
    const report = await read([parent, one, two]);
    expect(prsOn(report)).toEqual([['o/r#2']]);
    expect(heldWhy(report).map(([pr, why]) => [pr, why.kind])).toEqual([['o/r#1', 'waits']]);
  });

  test('a card whose PRs are stored [argon#2, zinc#1] with the project order [zinc, argon] merges zinc first', async () => {
    const both = ready('F1', 2, {
      links: links(null, link(2, {}, 'o/argon'), link(1, {}, 'o/zinc')),
    });
    const report = await read([both], { orders: new Map([[PROJECT, ['o/zinc', 'o/argon']]]) });
    expect(prsOn(report)).toEqual([['o/zinc#1', 'o/argon#2']]);
    const none = await read([both]);
    expect(none.trains[0]?.prs).toHaveLength(2);
  });
});

describe('r2 probe 2: what a merge frees comes from the Work transition rules', () => {
  const waiting = (spec: string): Task[] => [
    ready('F1', 1, { dependsOn: [waitOn('F2', 'build-after')] }),
    specOf(ready('F2', 2), spec),
  ];

  test('a build-after on a task whose spec asks for more than merged green stays a hold', async () => {
    const report = await read(waiting(BUILT_CHECK_ASKS_MORE));
    expect(prsOn(report)).toEqual([['o/r#2']]);
    expect(heldWhy(report).map(([, why]) => why.kind)).toEqual(['waits']);
  });

  test('a build-after on a task whose spec asks for merged green is freed by that merge: it rides after, on the same train', async () => {
    expect(prsOn(await read(waiting(BUILT_CHECK_ASKS)))).toEqual([['o/r#2', 'o/r#1']]);
  });
});

describe('r2 probe 3: the keeper’s reconciliation, shared', () => {
  const repos = (base: string): string => `# Make spec\n\n## Repos\n\no/r into ${base}\n`;

  test('a PR-free helper whose spec names the base of another task stacks the PR it ships in', async () => {
    const lead = ready('F1', 1);
    const helper = specOf(task('F3', 'work', { parent: { id: 'F1' } as never }), repos('base'));
    const base = ready('F2', 2, { links: links('base', link(2)) });
    expect(prsOn(await read([lead, helper, base]))).toEqual([['o/r#2', 'o/r#1']]);
  });

  test('a stale keeper row is removed when the spec no longer names that base', async () => {
    const row = {
      task: { id: 'F2' },
      until: 'stack-after',
      freedBy: 'merged',
      note: 'stack: the spec names the branch of the task below',
    };
    const stale = specOf(ready('F1', 1, { dependsOn: [row as never] }), repos('main'));
    const draft = task('F2', 'work', { links: links('base', link(2, { draft: true })) });
    const report = await read([stale, draft]);
    expect(prsOn(report)).toEqual([['o/r#1']]);
    expect(heldWhy(report)).toEqual([['o/r#2', { kind: 'building', tasks: ['F2'] }]]);
  });

  test('a stack that would close a loop is refused as the keeper refuses it: the PR stays free', async () => {
    const upper = specOf(ready('F1', 1), repos('base'));
    const lower = ready('F2', 2, { links: links('base', link(2)), dependsOn: [waitOn('F1', 'build-after')] });
    const report = await read([upper, lower]);
    expect(prsOn(report)[0]?.[0]).toBe('o/r#1');
  });
});

describe('r2 probe 4: tasks that are not shaped neither ride nor hold', () => {
  test("a task in triage, with no PR, under a PR's task is not on the train", async () => {
    const unshaped = task('F2', 'triage', { parent: { id: 'F1' } as never });
    const report = await read([ready('F1', 1), unshaped]);
    expect(report.trains[0]?.tasks).toEqual(['F1']);
  });

  test('a task in triage that links a green PR does not hold it', async () => {
    const report = await read([ready('F1', 1), task('F2', 'triage', { links: links(null, link(1)) })]);
    expect(prsOn(report)).toEqual([['o/r#1']]);
    expect(report.trains[0]?.tasks).toEqual(['F1']);
  });

  test('a PR only unshaped tasks link is on no train at all', async () => {
    const report = await read([task('F1', 'triage', { links: links(null, link(1)) })]);
    expect(report).toMatchObject({ trains: [], held: [] });
  });
});

describe('r2 probe 5: each claim keeps its project', () => {
  test('two PRs whose claims clash inside the project that owns them never share a train', async () => {
    const lowA = ready('F1', 1, { files: ['a.ts'] });
    const lowB = ready('F2', 1, { projectId: OTHER_PROJECT, files: ['same.ts'] });
    const other = ready('F3', 3, {
      projectId: OTHER_PROJECT,
      files: ['same.ts'],
      facts: { ...NO_FACTS, released: [{ id: 'F2' as never }] },
    });
    const report = await read([lowA, lowB, other]);
    expect(prsOn(report)).toEqual([['o/r#1'], ['o/r#3']]);
  });
});

describe('r2 probe 6: a PR is its repository and number, whatever the spelling', () => {
  test('12 PRs and a second spelling of the first are 12 PRs: no oversize at the cap of 12', async () => {
    const prs = Array.from({ length: 12 }, (_, at) => link(at + 1));
    const shouting = { ...link(1), url: 'https://github.com/O/R/pull/1', repo: 'O/R' };
    const report = await read([task('F1', 'work', { links: links(null, ...prs, shouting) })], { cap: 12 });
    expect(report.held).toEqual([]);
    expect(report.trains[0]?.prs).toHaveLength(12);
  });

  test('two tasks that link two spellings of one PR are one PR, under a cap of 1', async () => {
    const report = await read(
      [
        ready('F1', 1),
        task('F2', 'work', { links: links(null, { ...link(1), url: 'https://github.com/O/R/pull/1', repo: 'O/R' }) }),
      ],
      { cap: 1 },
    );
    expect(prsOn(report)).toEqual([['o/r#1']]);
    expect(report.trains[0]?.tasks).toEqual(['F1', 'F2']);
  });
});

describe('r2 probe 7: a green must name its head', () => {
  test('a PR whose checks pass but name no head is not ready', async () => {
    const { checksRevision: _head, ...bare } = link(1);
    const report = await read([task('F1', 'work', { links: links(null, bare as PrLink) })]);
    expect(report.trains).toEqual([]);
    expect(heldWhy(report)).toEqual([['o/r#1', { kind: 'building', tasks: ['F1'] }]]);
  });

  test('a draft, red checks and a task that is not being made are not ready either', async () => {
    const report = await read([
      task('F1', 'work', { links: links(null, link(1, { draft: true })) }),
      task('F2', 'work', { links: links(null, link(2, { checks: 'failing' })) }),
      task('F3', 'plans', { links: links(null, link(3)) }),
    ]);
    expect(report.held.map(each => each.why.kind)).toEqual(['building', 'building', 'building']);
  });
});

describe('r2 probe 8: the board cannot be read', () => {
  test('a task the daemon cannot read refuses the read: no train, and it says which', async () => {
    const report = await read([ready('F1', 1)], { unreadable: ['F404'] });
    expect(report).toEqual({ at: AT, cap: 12, unreadable: ['F404'], trains: [], held: [] });
  });
});

describe('the read itself', () => {
  test("answers in the wire shape, with the default cap and the clock's instant", async () => {
    const report = await read([ready('F1', 1, { files: ['a'] }), ready('F2', 2, { files: ['b'] })]);
    expect(WorkTrainsReportSchema.parse(report)).toEqual(report);
    expect(report).toMatchObject({ at: AT, cap: 12, unreadable: [] });
    expect(report.trains.map(train => train.tasks)).toEqual([['F1', 'F2']]);
  });

  test('an empty board has nothing; a project with no lanes still has its PRs offered', async () => {
    expect(await read([])).toEqual({ at: AT, cap: 12, unreadable: [], trains: [], held: [] });
    const two = task('F1', 'work', { links: links(null, link(1), link(2)) });
    const report = await read([two], { noLanes: true });
    expect(prsOn(report)).toEqual([['o/r#1', 'o/r#2']]);
  });

  test("an unnamed machine falls back to the first task's", async () => {
    const store = new MemoryBoardStore([ready('F1', 1)]);
    const report = await new WorkTrainsRead({
      store,
      lanes: new FakeLanes(),
      machineId: () => undefined,
      now: () => AT,
    }).read();
    expect(prsOn(report)).toEqual([['o/r#1']]);
  });

  test('a stack whose lower task merged is spent: the upper rides', async () => {
    const upper = specOf(ready('F1', 1), '# Make spec\n\n## Repos\n\no/r into base\n');
    const lower = task('F2', 'built', { links: links('base', mergedLink(2)) });
    expect(prsOn(await read([upper, lower]))).toEqual([['o/r#1']]);
    void NOW;
    void lanes;
  });
});

describe('the order of tasks on one PR', () => {
  test('tasks of one number are ordered by the kind letter, the rest by number', async () => {
    const shared = links(null, link(1));
    const report = await read([
      task('F5', 'work', { links: shared }),
      task('B5', 'work', { links: shared }),
      task('F10', 'work', { links: shared }),
      task('F9', 'work', { links: shared }),
    ]);
    expect(report.trains[0]?.tasks).toEqual(['B5', 'F5', 'F9', 'F10']);
  });
});
