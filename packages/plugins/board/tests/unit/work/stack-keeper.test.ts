import { describe, expect, test } from 'bun:test';
import {
  type BoardDependency,
  type PrLink,
  type Task,
  type TaskActionRequest,
  workSpecOf,
} from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { StackKeeper } from '../../../daemon/lib/work/stack-keeper.ts';
import { INTEGRATION_BRANCH, STACK_KIND, STACK_ROW_NOTE } from '../../../daemon/lib/work/stack.ts';
import { MACHINE, MemoryBoardStore } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const pr = (number: number, state: PrLink['state'] = 'open', base?: string, head?: string): PrLink => ({
  url: `https://github.com/o/r/pull/${String(number)}`,
  number,
  repo: 'o/r',
  state,
  draft: false,
  checks: 'passing',
  mergedAt: state === 'merged' ? '2026-12-01T00:00:00.000Z' : null,
  mergeSha: state === 'merged' ? 'a'.repeat(40) : null,
  releasedIn: null,
  polledAt: '2026-12-01T00:00:00.000Z',
  ...(base === undefined ? {} : { baseRefName: base }),
  ...(head === undefined ? {} : { headRefName: head }),
});
const links = (branch: string | null, ...prs: PrLink[]): Task['links'] => ({ prs, branch, commits: [], docs: [] });
const withSpec = (repos: string, over: Partial<Task> = {}, id = 'F2'): Task =>
  workTask(
    { spec: workSpecOf({ version: 1, markdown: `# Make spec\n\n## Goal\n\nx\n\n## Repos\n\n${repos}\n` }) },
    { id, ...over },
  );
const row = (id: string, note = STACK_ROW_NOTE, extra: Partial<BoardDependency> = {}): BoardDependency =>
  ({ task: { id }, until: STACK_KIND, freedBy: 'merged', note, ...extra }) as BoardDependency;

interface Call {
  readonly id: string;
  readonly request: TaskActionRequest;
  readonly requestId: string | undefined;
}

const rig = (tasks: readonly Task[], failing: (call: Call) => boolean = () => false) => {
  const store = new MemoryBoardStore(tasks);
  const calls: Call[] = [];
  const warnings: string[] = [];
  const keeper = new StackKeeper({
    store,
    machineId: () => MACHINE,
    act: async (id, request, requestId) => {
      const call = { id, request, requestId };
      calls.push(call);
      if (failing(call)) throw new Error('refused');
    },
    diagnostics: { warn: message => warnings.push(message) },
  });
  return { keeper, store, calls, warnings };
};

describe('StackKeeper.reconcile', () => {
  test('writes a stack-after block on the task below, freed by merged, with a marker note and no base', async () => {
    const lower = withSpec('o/r into main', { links: links('feature/a') }, 'F1');
    const { keeper, calls } = rig([lower, withSpec('o/r into feature/a')]);

    const report = await keeper.reconcile('F2' as never);

    expect(report).toEqual({ added: ['F1'], removed: [], problems: [] });
    expect(calls).toEqual([
      {
        id: 'F2',
        requestId: undefined,
        request: {
          action: 'block',
          kind: 'stack-after',
          on: { id: 'F1' },
          freedBy: 'merged',
          reason: STACK_ROW_NOTE,
        },
      },
    ]);
  });

  test('finds the task below by the head of its open PR when no branch was linked', async () => {
    const lower = workTask({}, { id: 'F1', links: links(null, pr(1, 'open', undefined, 'feature/a')) });
    const { keeper, calls } = rig([lower, withSpec('o/r into feature/a')]);
    expect(await keeper.reconcile('F2' as never)).toEqual({ added: ['F1'], removed: [], problems: [] });
    expect(calls).toHaveLength(1);
  });

  test('says a wait of the lead’s own on the target stands in the way, and leaves it alone', async () => {
    const lower = workTask({}, { id: 'F1', links: links('b') });
    const waiting = withSpec('o/r into b', {
      dependsOn: [{ task: { id: 'F1' }, until: 'build-after', freedBy: 'built' } as BoardDependency],
    });
    const { keeper, calls } = rig([lower, waiting]);
    const report = await keeper.reconcile('F2' as never);
    expect(calls).toEqual([]);
    expect(report.added).toEqual([]);
    expect(report.problems).toEqual([
      '&F2 is stacked on &F1 (o/r into b) but already waits on it for build-after, and a task holds one wait per target: free that wait and the stack wait is written; until then only it holds the PR',
    ]);
  });

  test('uses the board it is handed, and does nothing for a task that is not live make work with a spec', async () => {
    const lower = workTask({}, { id: 'F1', links: links('feature/a') });
    const upper = withSpec('o/r into feature/a');
    const { keeper, calls } = rig([lower, upper]);
    expect(await keeper.reconcile('F2' as never, new BoardIndex([lower, upper], MACHINE))).toMatchObject({
      added: ['F1'],
    });
    const none = rig([
      workTask({}, { id: 'F2' }),
      withSpec('o/r into feature/a', {}, 'F3'),
      withSpec('o/r into feature/a', { dropped: { reason: 'x', at: '2026-12-01T00:00:00.000Z' } as never }, 'F4'),
    ]);
    for (const id of ['F2', 'F3', 'F4', 'F9'])
      expect(await none.keeper.reconcile(id as never)).toEqual({ added: [], removed: [], problems: [] });
    expect(calls).toHaveLength(1);
    expect(none.calls).toEqual([]);
  });

  test('an unreadable Repos line changes nothing and is said in a sentence', async () => {
    const { keeper, calls } = rig([withSpec('the daemon and the app')]);
    const report = await keeper.reconcile('F2' as never);
    expect(calls).toEqual([]);
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]).toContain('&F2: the Repos line "the daemon and the app"');
  });

  test('a branch two open tasks work on changes nothing and is said', async () => {
    const { keeper, calls } = rig([
      workTask({}, { id: 'F1', links: links('b') }),
      workTask({}, { id: 'F3', links: links('b') }),
      withSpec('o/r into b'),
    ]);
    const report = await keeper.reconcile('F2' as never);
    expect(calls).toEqual([]);
    expect(report.problems[0]).toContain('&F1 and &F3 both work on that branch');
  });

  test('takes out a row the spec no longer names, with the reason, and says nothing of a task it already waits on', async () => {
    const lower = workTask({}, { id: 'F1', links: links('b') });
    const upper = withSpec('o/r into elsewhere', { dependsOn: [row('F1')] });
    const { keeper, calls } = rig([lower, upper]);
    const report = await keeper.reconcile('F2' as never);
    expect(report).toEqual({ added: [], removed: ['F1'], problems: [] });
    expect(calls[0]?.request).toEqual({
      action: 'unblock',
      kind: 'stack-after',
      on: { id: 'F1' },
      reason: 'the spec no longer names that base branch',
    });
    const same = rig([lower, withSpec('o/r into b', { dependsOn: [row('F1')] })]);
    expect(await same.keeper.reconcile('F2' as never)).toEqual({ added: [], removed: [], problems: [] });
    expect(same.calls).toEqual([]);
  });

  test('a wait of the lead’s whose event already happened is freed first and the stack wait takes its place', async () => {
    const built = workTask({ milestones: { builtAt: '2026-12-01T00:00:00.000Z' } }, { id: 'F1', links: links('b') });
    const waiting = withSpec('o/r into b', {
      dependsOn: [{ task: { id: 'F1' }, until: 'build-after', freedBy: 'built' } as BoardDependency],
    });
    const { keeper, calls } = rig([built, waiting]);
    expect(await keeper.reconcile('F2' as never)).toEqual({ added: ['F1'], removed: [], problems: [] });
    expect(calls.map(call => [call.request.action, (call.request as { kind?: string }).kind])).toEqual([
      ['unblock', 'build-after'],
      ['block', 'stack-after'],
    ]);
  });

  test('a spent wait that cannot be freed is reported, and the stack wait is not written beside it', async () => {
    const built = workTask({ milestones: { builtAt: '2026-12-01T00:00:00.000Z' } }, { id: 'F1', links: links('b') });
    const waiting = withSpec('o/r into b', {
      dependsOn: [{ task: { id: 'F1' }, until: 'build-after', freedBy: 'built' } as BoardDependency],
    });
    const { keeper, calls } = rig([built, waiting], call => call.request.action === 'unblock');
    expect(await keeper.reconcile('F2' as never)).toEqual({
      added: [],
      removed: [],
      problems: ['&F2 could not free its build-after wait on &F1: refused'],
    });
    expect(calls).toHaveLength(1);
  });

  test('takes out the row of a lower task found by its PR head only, once the spec stops naming it', async () => {
    const byHead = workTask({}, { id: 'F1', links: links(null, pr(1, 'open', undefined, 'feature/a')) });
    const { keeper, calls } = rig([byHead, withSpec('o/r', { dependsOn: [row('F1')] })]);
    expect(await keeper.reconcile('F2' as never)).toEqual({ added: [], removed: ['F1'], problems: [] });
    expect(calls).toHaveLength(1);
  });

  test('a refused write is reported for that task and the others still go on', async () => {
    const tasks = [
      workTask({}, { id: 'F1', links: links('b') }),
      workTask({}, { id: 'F3', links: links('c') }),
      withSpec('o/r into b\no/r into c', { dependsOn: [row('F5')] }),
      workTask({}, { id: 'F5', links: links('gone') }),
    ];
    const { keeper } = rig(tasks, call => call.id === 'F2' && call.request.action === 'unblock');
    const report = await keeper.reconcile('F2' as never);
    expect(report.added).toEqual(['F1', 'F3']);
    expect(report.problems).toEqual(['&F2 could not drop its wait on &F5: refused']);
    const adding = rig(
      tasks,
      call => call.request.action === 'block' && (call.request as { on?: { id: string } }).on?.id === 'F1',
    );
    const second = await adding.keeper.reconcile('F2' as never);
    expect(second.added).toEqual(['F3']);
    expect(second.problems).toEqual(['&F2 could not wait on &F1: refused']);
  });
});

describe('StackKeeper.retargetNotes', () => {
  const merged = (over: Partial<Task> = {}): Task =>
    workTask({}, { id: 'F1', links: links('b', pr(1, 'merged')), ...over });
  const upper = (over: Partial<Task> = {}): Task =>
    workTask(
      {},
      { id: 'F2', links: links(null, pr(2), pr(9, 'closed'), pr(8, 'merged')), dependsOn: [row('F1')], ...over },
    );

  test('writes one card note naming the open PRs and where to retarget, once per merge of the task below', async () => {
    const { keeper, calls } = rig([merged(), upper()]);
    const noted = await keeper.retargetNotes(new BoardIndex([merged(), upper()], MACHINE));
    expect(noted).toEqual(['F2']);
    expect(calls).toEqual([
      {
        id: 'F2',
        requestId: `stack-retarget:F2:F1:${'a'.repeat(40)}`,
        request: {
          action: 'note',
          text: `Retarget https://github.com/o/r/pull/2 onto ${INTEGRATION_BRANCH}: &F1 merged.`,
        },
      },
      {
        id: 'F2',
        requestId: undefined,
        request: { action: 'unblock', kind: 'stack-after', on: { id: 'F1' }, reason: '&F1 merged' },
      },
    ]);
  });

  test('a lower task revised since its merge (spec v2, only a merged v1 PR) tells nobody to retarget, and keeps the wait', async () => {
    const revised = merged({
      work: { kind: 'make', stage: 'work', spec: workSpecOf({ version: 2, markdown: '## Goal\n\nrevised\n' }) },
      links: links('b', { ...pr(1, 'merged'), specVersion: 1 } as PrLink),
    });
    const { keeper, calls } = rig([revised, upper()]);

    const noted = await keeper.retargetNotes(new BoardIndex([revised, upper()], MACHINE));

    expect(noted).toEqual([]);
    expect(calls).toEqual([]);
  });

  test('names only the open PRs of the spec that stands when it tells the lead where to retarget', async () => {
    const stale = { ...pr(7), specVersion: 1 } as PrLink;
    const current = { ...pr(2), specVersion: 2 } as PrLink;
    const revisedUpper = upper({
      work: { kind: 'make', stage: 'work', spec: workSpecOf({ version: 2, markdown: '## Goal\n\nrevised\n' }) },
      links: links(null, stale, current),
    });
    const { keeper, calls } = rig([merged(), revisedUpper]);

    await keeper.retargetNotes(new BoardIndex([merged(), revisedUpper], MACHINE));

    expect((calls[0]?.request as { text: string } | undefined)?.text).toBe(
      `Retarget https://github.com/o/r/pull/2 onto ${INTEGRATION_BRANCH}: &F1 merged.`,
    );
  });

  test('a task with no open PR is told "its PR", and a merge with no sha is keyed by its url', async () => {
    const lower = merged({ links: links('b', { ...pr(1, 'merged'), mergeSha: null } as PrLink) });
    const { keeper, calls } = rig([lower, upper({ links: links(null) })]);
    await keeper.retargetNotes(new BoardIndex([lower, upper({ links: links(null) })], MACHINE));
    expect(calls[0]?.requestId).toBe('stack-retarget:F2:F1:https://github.com/o/r/pull/1');
    expect(calls[0]?.request).toEqual({
      action: 'note',
      text: `Retarget its PR onto ${INTEGRATION_BRANCH}: &F1 merged.`,
    });
  });

  test('names the base the merged PR really had, else the base the task below’s current spec names, else the integration branch', async () => {
    const real = merged({ links: links('b', pr(1, 'merged', 'release/1')) });
    const specced = withSpec('o/r into feature/z', { links: links('b', pr(1, 'merged')) }, 'F1');
    const text = async (lower: Task): Promise<string> => {
      const { keeper, calls } = rig([lower, upper()]);
      await keeper.retargetNotes(new BoardIndex([lower, upper()], MACHINE));
      return (calls[0]?.request as { text: string } | undefined)?.text ?? '';
    };
    expect(await text(real)).toBe('Retarget https://github.com/o/r/pull/2 onto release/1: &F1 merged.');
    expect(await text(specced)).toBe('Retarget https://github.com/o/r/pull/2 onto feature/z: &F1 merged.');
    expect(await text(merged())).toBe(`Retarget https://github.com/o/r/pull/2 onto ${INTEGRATION_BRANCH}: &F1 merged.`);
  });

  test('reads the spec of a task below that the store no longer has from the board it was handed', async () => {
    const specced = withSpec('o/r into feature/z', { links: links('b', pr(1, 'merged')) }, 'F1');
    const { keeper, store, calls } = rig([specced, upper()]);
    const get = store.get.bind(store);
    store.get = async id => (id === 'F1' ? undefined : await get(id));
    await keeper.retargetNotes(new BoardIndex([specced, upper()], MACHINE));
    expect((calls[0]?.request as { text: string } | undefined)?.text).toContain('onto feature/z');
  });

  test.each([
    ['the task below has not merged', merged({ links: links('b', pr(1)) }), upper()],
    [
      'the row was freed',
      merged(),
      upper({ dependsOn: [row('F1', STACK_ROW_NOTE, { freedAt: '2026-12-01T00:00:00.000Z' })] }),
    ],
    [
      'the row was overridden',
      merged(),
      upper({
        dependsOn: [
          row('F1', STACK_ROW_NOTE, { override: { by: 'owner', reason: 'go', at: '2026-12-01T00:00:00.000Z' } }),
        ],
      }),
    ],
    ['the row is a person’s own', merged(), upper({ dependsOn: [row('F1', 'by hand')] })],
    ['the task below is not on the board', workTask({}, { id: 'F7' }), upper()],
    ['the stacked task is done', merged(), workTask({ stage: 'done' }, { id: 'F2', dependsOn: [row('F1')] })],
  ])('writes no note when %s', async (_name, lower, stacked) => {
    const { keeper, calls } = rig([lower, stacked]);
    expect(await keeper.retargetNotes(new BoardIndex([lower, stacked], MACHINE))).toEqual([]);
    expect(calls).toEqual([]);
  });

  test('a refused note is warned and the rest goes on', async () => {
    const { keeper, warnings } = rig([merged(), upper()], () => true);
    expect(await keeper.retargetNotes(new BoardIndex([merged(), upper()], MACHINE))).toEqual([]);
    expect(warnings).toEqual(['board: could not note the retarget on &F2: refused']);
  });

  test('a note that was not written leaves the wait in place, and a wait that could not be freed is warned', async () => {
    const noteRefused = rig([merged(), upper()], call => call.request.action === 'note');
    await noteRefused.keeper.retargetNotes(new BoardIndex([merged(), upper()], MACHINE));
    expect(noteRefused.calls.map(call => call.request.action)).toEqual(['note']);
    const freeRefused = rig([merged(), upper()], call => call.request.action === 'unblock');
    expect(await freeRefused.keeper.retargetNotes(new BoardIndex([merged(), upper()], MACHINE))).toEqual(['F2']);
    expect(freeRefused.warnings).toEqual(['board: could not free the stack wait of &F2: refused']);
  });
});

describe('StackKeeper.tick', () => {
  test('reconciles every live make task with a spec, then writes the retarget notes', async () => {
    const lower = workTask({}, { id: 'F1', links: links('b', pr(1, 'merged')) });
    const { keeper, calls } = rig([
      lower,
      withSpec('o/r into b', { dependsOn: [row('F1')] }),
      withSpec('o/r into c', {}, 'F3'),
      workTask({}, { id: 'F4' }),
    ]);
    await keeper.tick();
    expect(calls.map(call => [call.id, call.request.action])).toEqual([
      ['F2', 'note'],
      ['F2', 'unblock'],
    ]);
  });

  test('says each problem and each failure by name, and goes on', async () => {
    const { keeper, store, warnings } = rig([withSpec('who knows'), withSpec('o/r into b', {}, 'F3')]);
    const get = store.get.bind(store);
    store.get = async id => {
      if (id === 'F3') throw new Error('the store is busy');
      return await get(id);
    };
    await keeper.tick();
    expect(warnings.sort()).toEqual([
      'board: stack: &F2: the Repos line "who knows" is not "<repo> into <branch>" or a plain "<repo>": write one repository per line, for example "ferretry/app into feature/base" or "ferretry/app"',
      'board: stack: &F3: the store is busy',
    ]);
  });

  test('an aborted tick stops at the next task', async () => {
    const { keeper } = rig([withSpec('o/r')]);
    const stop = new AbortController();
    stop.abort();
    await expect(keeper.tick(stop.signal)).rejects.toThrow();
  });
});

describe('StackKeeper.mergeTarget', () => {
  test('says the repos the spec names and, for each stack wait, the task below with where the PR goes after it', async () => {
    const lower = withSpec('o/r into main', { links: links('feature/a', pr(1, 'open', 'release/1')) }, 'F1');
    const upper = withSpec('o/r into feature/a\no/s', { dependsOn: [row('F1')] });
    const { keeper } = rig([lower, upper]);
    expect(await keeper.mergeTarget('F2' as never)).toEqual({
      repos: [
        { repo: 'o/r', base: 'feature/a' },
        { repo: 'o/s', base: null },
      ],
      stacked: [{ task: { id: 'F1' }, retarget: 'release/1' }],
    });
  });

  test('finds the line of a lower task known only by its PR head, and falls back to its spec and to the integration branch', async () => {
    const byHead = workTask({}, { id: 'F1', links: links(null, pr(1, 'open', undefined, 'feature/a')) });
    const upper = withSpec('o/r into feature/a', { dependsOn: [row('F1')] });
    expect((await rig([byHead, upper]).keeper.mergeTarget('F2' as never)).stacked).toEqual([
      { task: { id: 'F1' }, retarget: INTEGRATION_BRANCH },
    ]);
    const specced = withSpec('o/r into feature/z', { links: links('feature/a') }, 'F1');
    expect((await rig([specced, upper]).keeper.mergeTarget('F2' as never)).stacked[0]?.retarget).toBe('feature/z');
  });

  test('names the base of the repo the lower task really works in, not the first line any of its PR heads matches', async () => {
    const lower = workTask(
      {},
      {
        id: 'F1',
        links: links(null, pr(1, 'open', 'release/r', 'feature/a'), {
          ...pr(2, 'open', 'release/s', 'other'),
          repo: 'o/s',
          url: 'https://github.com/o/s/pull/2',
        }),
      },
    );
    const upper = withSpec('o/s into feature/a\no/r into feature/a', { dependsOn: [row('F1')] });
    expect((await rig([lower, upper]).keeper.mergeTarget('F2' as never)).stacked).toEqual([
      { task: { id: 'F1' }, retarget: 'release/r' },
    ]);
  });

  test('tells nothing of a row that is not the keeper’s, a task below that is gone, or a task that is gone', async () => {
    const lower = workTask({}, { id: 'F1', links: links('b') });
    const hand = withSpec('o/r into b', { dependsOn: [row('F1', 'by hand')] });
    expect((await rig([lower, hand]).keeper.mergeTarget('F2' as never)).stacked).toEqual([]);
    const orphan = withSpec('o/r into b', { dependsOn: [row('F8')] });
    expect((await rig([orphan]).keeper.mergeTarget('F2' as never)).stacked).toEqual([]);
    expect(await rig([]).keeper.mergeTarget('F2' as never)).toEqual({ repos: [], stacked: [] });
  });

  test('a spec that cannot be read names no repo', async () => {
    expect((await rig([withSpec('who knows')]).keeper.mergeTarget('F2' as never)).repos).toEqual([]);
    expect((await rig([workTask({}, { id: 'F2' })]).keeper.mergeTarget('F2' as never)).repos).toEqual([]);
  });
});

describe('StackKeeper.tick warns once', () => {
  test('a problem that stands is said on the first tick only, again when it changes, and again after it went', async () => {
    const { keeper, store, warnings } = rig([withSpec('who knows')]);
    await keeper.tick();
    await keeper.tick();
    expect(warnings).toHaveLength(1);
    await store.write('F2' as never, async current => ({
      task: {
        ...(current as Task),
        work: {
          ...(current as Task).work,
          spec: workSpecOf({ version: 2, markdown: '# Make spec\n\n## Goal\n\nx\n\n## Repos\n\nstill who knows\n' }),
        },
      } as Task,
      result: null,
    }));
    await keeper.tick();
    expect(warnings).toHaveLength(2);
    await store.write('F2' as never, async current => ({
      task: {
        ...(current as Task),
        work: {
          ...(current as Task).work,
          spec: workSpecOf({ version: 3, markdown: '# Make spec\n\n## Goal\n\nx\n\n## Repos\n\no/r\n' }),
        },
      } as Task,
      result: null,
    }));
    await keeper.tick();
    await store.write('F2' as never, async current => ({
      task: {
        ...(current as Task),
        work: {
          ...(current as Task).work,
          spec: workSpecOf({ version: 4, markdown: '# Make spec\n\n## Goal\n\nx\n\n## Repos\n\nstill who knows\n' }),
        },
      } as Task,
      result: null,
    }));
    await keeper.tick();
    expect(warnings).toHaveLength(3);
  });

  test('forgets a task that is no longer looked at', async () => {
    const { keeper, store, warnings } = rig([withSpec('who knows')]);
    await keeper.tick();
    await store.write('F2' as never, async current => ({
      task: { ...(current as Task), dropped: { reason: 'x', at: '2026-12-01T00:00:00.000Z' } } as Task,
      result: null,
    }));
    await keeper.tick();
    await store.write('F2' as never, async current => ({
      task: { ...(current as Task), dropped: null } as Task,
      result: null,
    }));
    await keeper.tick();
    expect(warnings).toHaveLength(2);
  });
});
