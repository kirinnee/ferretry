import { describe, expect, test } from 'bun:test';
import { NO_FACTS, type PrLink, type Task, workSpecOf } from '../../../contract/index.ts';
import { type WorkTrainsReport, WorkTrainsReportSchema } from '../../../contract/work-trains.ts';
import type { WorkAtOptions } from '../../../daemon/lib/board/index.ts';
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
type Stage = 'spec' | 'plans' | 'work' | 'built' | 'proven' | 'triage';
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
  /** The listing leaves the closed lane out, as the SQLite store's open scope does (a proven task is loaded only when named). */
  readonly hideProven?: boolean;
  readonly eligibleUnreadable?: readonly string[];
}
const read = async (tasks: readonly Task[], options: Options = {}): Promise<WorkTrainsReport> => {
  const store = new MemoryBoardStore(
    tasks,
    (options.unreadable ?? []).map(id => ({ id, reason: 'damaged' })),
  );
  const sets = options.noLanes === true ? new Map() : undefined;
  const listed =
    options.hideProven === true || options.eligibleUnreadable !== undefined
      ? {
          read: async (scope: Parameters<typeof store.read>[0]) => {
            const all = await store.read(scope);
            return { ...all, cards: all.cards.filter(each => each.work?.stage !== 'proven') };
          },
          many: async (ids: Parameters<typeof store.many>[0]) => await store.many(ids),
          childrenOf: async (ids: Parameters<typeof store.childrenOf>[0]) => await store.childrenOf(ids),
          get: async (id: Parameters<typeof store.get>[0]) => await store.get(id),
          workAt: async (stages: Parameters<typeof store.workAt>[0], policy?: WorkAtOptions) => {
            policy?.onQuarantined?.(options.eligibleUnreadable ?? []);
            return (await store.workAt(stages)).filter(task => !options.eligibleUnreadable?.includes(task.id));
          },
        }
      : store;
  const source = new FakeLanes(sets, new Map(), options.orders);
  return await new WorkTrainsRead(
    { store: listed, lanes: source, machineId: () => MACHINE, now: () => AT },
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

describe('r3 probe 1: the stack settles, whatever order the tasks come in', () => {
  const repos = (base: string): string => `# Make spec\n\n## Repos\n\no/r into ${base}\n`;
  const row = (on: string) =>
    ({
      task: { id: on },
      until: 'stack-after',
      freedBy: 'merged',
      note: 'stack: the spec names the branch of the task below',
    }) as never;

  test('an upper stack the stale reverse row refused is written once that row is gone: the base rides first, in both orders', async () => {
    // F-low says "into base" on branch upper; F-high is the base (branch base) whose spec now says "into main" and still holds the old row on F-low.
    for (const [upper, base] of [
      ['F1', 'F2'],
      ['F2', 'F1'],
    ] as const) {
      const top = specOf(ready(upper, 1, { links: links('upper', link(1)) }), repos('base'));
      const bottom = specOf(ready(base, 2, { links: links('base', link(2)), dependsOn: [row(upper)] }), repos('main'));
      expect(prsOn(await read([top, bottom]))).toEqual([['o/r#2', 'o/r#1']]);
    }
  });
});

describe('r3 probe 2: one freshest, head-bound state per PR', () => {
  const at = (time: string, over: Partial<PrLink> = {}): PrLink => link(1, { polledAt: time, ...over });

  test('a newer closed observation on another task takes the PR off every train', async () => {
    const report = await read([
      task('F1', 'work', { links: links(null, at('2026-12-20T09:00:00.000Z')) }),
      task('F2', 'work', { links: links(null, at('2026-12-20T10:00:00.000Z', { state: 'closed' })) }),
    ]);
    expect(report).toMatchObject({ trains: [], held: [] });
  });

  test('a newer red observation from a task that is not shaped holds the PR, and the unshaped task is not listed', async () => {
    const red = at('2026-12-20T10:00:00.000Z', { checks: 'failing', checksRevision: 'c'.repeat(40) });
    const report = await read([
      task('F1', 'work', { links: links(null, at('2026-12-20T09:00:00.000Z')) }),
      task('F2', 'triage', { links: links(null, red) }),
    ]);
    expect(report.trains).toEqual([]);
    expect(heldWhy(report)).toEqual([['o/r#1', { kind: 'building', tasks: ['F1'] }]]);
  });

  test('two spellings on one task, old green and newer red, hold the PR once, with the task listed once', async () => {
    const old = at('2026-12-20T09:00:00.000Z');
    const newer = {
      ...at('2026-12-20T10:00:00.000Z', { checks: 'failing' }),
      url: 'https://github.com/O/R/pull/1',
      repo: 'O/R',
    };
    const report = await read([task('F1', 'work', { links: links(null, old, newer) })]);
    expect(report.trains).toEqual([]);
    expect(heldWhy(report)).toEqual([['o/r#1', { kind: 'building', tasks: ['F1'] }]]);
  });

  test('observations of the same moment that disagree hold the PR conservatively', async () => {
    const report = await read([
      task('F1', 'work', { links: links(null, at('2026-12-20T09:00:00.000Z')) }),
      task('F2', 'work', { links: links(null, at('2026-12-20T09:00:00.000Z', { checks: 'failing' })) }),
    ]);
    expect(report.trains).toEqual([]);
    expect(report.held.map(each => each.why.kind)).toEqual(['building']);
  });

  test('a newer green on a new head frees a PR an older task still saw as red', async () => {
    const report = await read([
      task('F1', 'work', { links: links(null, at('2026-12-20T09:00:00.000Z', { checks: 'failing' })) }),
      task('F2', 'work', { links: links(null, at('2026-12-20T10:00:00.000Z', { checksRevision: 'd'.repeat(40) })) }),
    ]);
    expect(prsOn(report)).toEqual([['o/r#1']]);
    expect(report.trains[0]?.tasks).toEqual(['F1', 'F2']);
  });

  test('a link never polled is no evidence', async () => {
    const report = await read([
      task('F1', 'work', {
        links: links(null, at('2026-12-20T09:00:00.000Z', { state: 'unknown', polledAt: null, checks: 'none' })),
      }),
    ]);
    expect(report).toMatchObject({ trains: [], held: [] });
  });
});

describe('r3 probe 3: the train lists the tasks that ship in the PR', () => {
  test('a shaped PR-free helper of the task that links the PR is listed, and an unshaped one is not', async () => {
    const lead = ready('F1', 1, { files: ['lead.ts'] });
    const helper = task('F2', 'work', { parent: { id: 'F1' } as never, files: ['helper.ts'] });
    const unshaped = task('F3', 'triage', { parent: { id: 'F1' } as never });
    const report = await read([lead, helper, unshaped]);
    expect(report.trains[0]?.prs[0]?.tasks).toEqual(['F1', 'F2']);
    expect(report.trains[0]?.tasks).toEqual(['F1', 'F2']);
    expect(report.trains[0]?.files).toEqual(['helper.ts', 'lead.ts']);
  });

  test('an umbrella lead above two PRs is listed on both and once on the train', async () => {
    const lead = task('F10', 'plans');
    const one = ready('F1', 1, { parent: { id: 'F10' } as never, files: ['a.ts'] });
    const two = ready('F2', 2, { parent: { id: 'F10' } as never, files: ['b.ts'] });
    const report = await read([lead, one, two]);
    expect(report.trains[0]?.prs.map(each => each.tasks)).toEqual([
      ['F1', 'F10'],
      ['F2', 'F10'],
    ]);
    expect(report.trains[0]?.tasks).toEqual(['F1', 'F10', 'F2']);
  });
});

describe('r3 probe 4: the cap groups as W2 does', () => {
  const thirteen = (): Task[] =>
    Array.from({ length: 13 }, (_, at) => ready(`F${String(at + 1)}`, at + 1, { files: [`f${String(at)}.ts`] }));
  const bridge = (over: Partial<Task> = {}): Task =>
    task('F20', 'proven', { files: Array.from({ length: 13 }, (_, at) => `f${String(at)}.ts`), ...over });

  test('a proven bridge task nothing references, which the open listing leaves out, still makes one unit of 13: all held', async () => {
    const report = await read([...thirteen(), bridge()], { cap: 12, hideProven: true });
    expect(report.trains).toEqual([]);
    expect(report.held.filter(each => each.why.kind === 'oversize')).toHaveLength(13);
  });

  test('a proven bridge task a wait names is loaded with the board and does the same', async () => {
    const [first, ...rest] = thirteen();
    const named = { ...(first as Task), dependsOn: [waitOn('F20', 'built')] };
    const report = await read([named, ...rest, bridge()], { cap: 12, hideProven: true });
    expect(report.held.filter(each => each.why.kind === 'oversize')).toHaveLength(13);
  });

  test('without the bridge the same 13 PRs are not a unit: none is held for its size', async () => {
    const report = await read(thirteen(), { cap: 12, hideProven: true });
    expect(report.held.some(each => each.why.kind === 'oversize')).toBe(false);
    expect(report.trains).toHaveLength(2);
  });
});

test('trains answer with a quarantine notice when the closed W2 eligible set contains an unreadable row', async () => {
  const report = await read([ready('F1', 1), task('F2', 'proven')], { hideProven: true, eligibleUnreadable: ['F2'] });
  expect(report).toEqual({ at: AT, cap: 12, unreadable: ['F2'], trains: [], held: [] });
});

describe('W3f: the ONE freshest state per canonical PR is written onto the copy before anything reads it', () => {
  const OLD = '2026-12-20T09:00:00.000Z';
  const NEW = '2026-12-20T10:00:00.000Z';
  const spelled = (n: number, over: Partial<PrLink>): PrLink => ({
    ...link(n, over, 'O/R'),
    url: `https://github.com/O/R/pull/${String(n)}`,
  });
  const early = (over: Partial<PrLink>, repo = 'o/early'): PrLink => link(1, over, repo);
  const ORDER = new Map([[PROJECT, ['o/early', 'o/late']]]);

  test('repo order reads the fresh state of the earlier PR, an old closed row of a green card and a fresh open row of a triage card', async () => {
    const report = await read(
      [
        task('F1', 'work', { links: links(null, link(2, {}, 'o/late'), early({ state: 'closed', polledAt: OLD })) }),
        task('F2', 'triage', {
          links: links(null, {
            ...early({ checks: 'failing', polledAt: NEW }),
            url: 'https://github.com/O/Early/pull/1',
            repo: 'O/Early',
          }),
        }),
      ],
      { orders: ORDER },
    );
    expect(report.trains).toEqual([]);
    expect(report.held.map(each => each.pr).sort()).toEqual(['o/early#1', 'o/late#2']);
  });

  test('repo order: the earlier PR fresh closed removes it from the plan, whatever the stored row said', async () => {
    const report = await read(
      [
        task('F1', 'work', { links: links(null, link(2, {}, 'o/late'), early({ polledAt: OLD })) }),
        task('F2', 'triage', { links: links(null, early({ state: 'closed', polledAt: NEW })) }),
      ],
      { orders: ORDER },
    );
    expect(prsOn(report)).toEqual([['o/late#2']]);
    expect(report.held).toEqual([]);
  });

  test('a build-after is freed only when the merge the fresh states make builds the task', async () => {
    const report = await read([
      ready('F1', 1, { dependsOn: [waitOn('F2', 'build-after')] }),
      specOf(
        task('F2', 'work', { links: links(null, link(2), link(3, { state: 'closed', polledAt: OLD })) }),
        BUILT_CHECK_ASKS,
      ),
      task('F3', 'triage', { links: links(null, spelled(3, { checks: 'failing', polledAt: NEW })) }),
    ]);
    expect(prsOn(report)).toEqual([['o/r#2']]);
    expect(heldWhy(report).map(([pr, why]) => [pr, why.kind])).toEqual([
      ['o/r#1', 'waits'],
      ['o/r#3', 'building'],
    ]);
  });

  test('observations of one moment that disagree on the state hold the PR once, in either listing order', async () => {
    const open = link(1, { state: 'open', polledAt: NEW });
    const closed = link(1, { state: 'closed', polledAt: NEW });
    for (const pair of [
      [open, closed],
      [closed, open],
    ] as const) {
      const report = await read([
        task('F1', 'work', { links: links(null, pair[0]) }),
        task('F2', 'work', { links: links(null, pair[1]) }),
      ]);
      expect(report.trains).toEqual([]);
      expect(heldWhy(report)).toEqual([['o/r#1', { kind: 'building', tasks: ['F1', 'F2'] }]]);
    }
  });

  test('a contested merge never satisfies a wait', async () => {
    const waiter = ready('F1', 1, { dependsOn: [waitOn('F2')] });
    const merged = link(2, { state: 'merged', mergedAt: NEW, mergeSha: 'a'.repeat(40), polledAt: NEW });
    for (const pair of [
      [merged, link(2, { polledAt: NEW })],
      [link(2, { polledAt: NEW }), merged],
    ] as const) {
      const report = await read([
        waiter,
        task('F2', 'work', { links: links(null, pair[0]) }),
        task('F3', 'triage', { links: links(null, pair[1]) }),
      ]);
      expect(heldWhy(report).filter(([pr]) => pr === 'o/r#1')).toEqual([
        ['o/r#1', { kind: 'waits', waits: [{ task: 'F1', on: 'F2', until: 'shipped' }], repoWaits: [] }],
      ]);
    }
  });
});

describe('W3f round 1: contradicting observations of one moment resolve by their content, never by row order', () => {
  const NEW = '2026-12-20T10:00:00.000Z';
  const RELEASE = { version: '1.0.0', tag: 'v1.0.0', at: NEW };
  const MERGE = { state: 'merged' as const, mergedAt: NEW, mergeSha: 'a'.repeat(40), polledAt: NEW };
  const held = (pr: string, until: string): ReturnType<typeof heldWhy>[number] => [
    pr,
    { kind: 'waits', waits: [{ task: 'F1', on: 'F2', until }], repoWaits: [] },
  ];

  test('a merged and released row beside an open one of the same moment holds a release-after, in either listing order', async () => {
    const merged = { ...link(2, MERGE), releasedIn: RELEASE };
    const open = { ...link(2, { polledAt: NEW }), url: 'https://github.com/O/R/pull/2', repo: 'O/R' };
    for (const pair of [
      [merged, open],
      [open, merged],
    ] as const) {
      const report = await read([
        ready('F1', 1, { dependsOn: [waitOn('F2', 'release-after')] }),
        task('F2', 'built', { links: links(null, pair[0]) }),
        task('F3', 'triage', { links: links(null, pair[1]) }),
      ]);
      expect(heldWhy(report).filter(([pr]) => pr === 'o/r#1')).toEqual([held('o/r#1', 'release-after')]);
      expect(prsOn(report).flat()).not.toContain('o/r#1');
    }
  });

  test('round 2: two merged rows of one moment that name different merge commits are contested: the wait stays held, in either order', async () => {
    const one = { ...link(2, MERGE), releasedIn: RELEASE };
    const other = {
      ...link(2, { ...MERGE, mergeSha: 'c'.repeat(40) }),
      releasedIn: RELEASE,
      url: 'https://github.com/O/R/pull/2',
      repo: 'O/R',
    };
    for (const pair of [
      [one, other],
      [other, one],
    ] as const) {
      const report = await read([
        ready('F1', 1, { dependsOn: [waitOn('F2', 'release-after')] }),
        task('F2', 'built', { links: links(null, pair[0]) }),
        task('F3', 'triage', { links: links(null, pair[1]) }),
      ]);
      expect(heldWhy(report).filter(([pr]) => pr === 'o/r#1')).toEqual([held('o/r#1', 'release-after')]);
      expect(prsOn(report).flat()).not.toContain('o/r#1');
    }
  });

  const buildAfter = (rows: readonly PrLink[]): Task[] => [
    ready('F1', 1, { dependsOn: [waitOn('F2', 'build-after')] }),
    specOf(task('F2', 'work', { links: links(null, rows[0] as PrLink) }), BUILT_CHECK_ASKS),
    task('F3', 'triage', { links: links(null, rows[1] as PrLink) }),
  ];

  test('two rows of one moment that disagree on the checks and the head free no wait, in either listing order', async () => {
    const green = link(2, { polledAt: NEW });
    const other = link(2, { polledAt: NEW, checks: 'failing', checksRevision: 'c'.repeat(40) });
    for (const rows of [
      [green, other],
      [other, green],
    ] as const) {
      const report = await read(buildAfter(rows));
      expect(heldWhy(report).map(([pr, why]) => [pr, why.kind])).toEqual([
        ['o/r#1', 'waits'],
        ['o/r#2', 'building'],
      ]);
    }
    const merged = [link(2, MERGE), link(2, { ...MERGE, checks: 'failing', checksRevision: 'c'.repeat(40) })] as const;
    for (const rows of [merged, [merged[1], merged[0]] as const])
      expect(heldWhy(await read(buildAfter(rows))).map(([, why]) => why.kind)).toContain('waits');
  });

  test('observations that agree on every fact are the PR as they say it: the wait is freed', async () => {
    const report = await read(buildAfter([link(2, { polledAt: NEW }), link(2, { polledAt: NEW })]));
    expect(prsOn(report)).toEqual([['o/r#2', 'o/r#1']]);
  });
});
