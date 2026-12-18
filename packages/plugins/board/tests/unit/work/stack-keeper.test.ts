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
import { STACK_KIND, stackNote } from '../../../daemon/lib/work/stack.ts';
import { MACHINE, MemoryBoardStore } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const pr = (number: number, state: PrLink['state'] = 'open'): PrLink => ({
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
});
const links = (branch: string | null, ...prs: PrLink[]): Task['links'] => ({ prs, branch, commits: [], docs: [] });
const withSpec = (repos: string, over: Partial<Task> = {}, id = 'F2'): Task =>
  workTask(
    { spec: workSpecOf({ version: 1, markdown: `# Make spec\n\n## Goal\n\nx\n\n## Repos\n\n${repos}\n` }) },
    { id, ...over },
  );
const row = (id: string, note = stackNote('main'), extra: Partial<BoardDependency> = {}): BoardDependency =>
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
  test('writes a stack-after block on the task below, freed by merged, noting the base the lower task merges into', async () => {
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
          reason: stackNote('main'),
        },
      },
    ]);
  });

  test('a lower task with no spec, or a plain repo line, retargets onto the integration branch', async () => {
    const bare = workTask({}, { id: 'F1', links: links('feature/a') });
    const plain = withSpec('o/r', { links: links('feature/a') }, 'F1');
    for (const lower of [bare, plain]) {
      const { keeper, calls } = rig([lower, withSpec('o/r into feature/a')]);
      await keeper.reconcile('F2' as never);
      expect(calls.map(call => (call.request as { reason: string }).reason)).toEqual([stackNote(null)]);
    }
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

  test('a lower task that vanished between the read and the write retargets onto the integration branch', async () => {
    const lower = workTask({}, { id: 'F1', links: links('b') });
    const { keeper, store, calls } = rig([lower, withSpec('o/r into b')]);
    const get = store.get.bind(store);
    // The lower task is on the board the keeper was handed, but gone from the store by the time its spec is read.
    store.get = async id => (id === 'F1' ? undefined : await get(id));
    await keeper.reconcile('F2' as never, new BoardIndex([lower, withSpec('o/r into b')], MACHINE));
    expect(calls[0]?.request).toMatchObject({ reason: stackNote(null) });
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
        request: { action: 'note', text: 'Retarget https://github.com/o/r/pull/2 onto main: &F1 merged.' },
      },
      {
        id: 'F2',
        requestId: undefined,
        request: { action: 'unblock', kind: 'stack-after', on: { id: 'F1' }, reason: '&F1 merged' },
      },
    ]);
  });

  test('a task with no open PR is told "its PR", and a merge with no sha is keyed by its url', async () => {
    const lower = merged({ links: links('b', { ...pr(1, 'merged'), mergeSha: null } as PrLink) });
    const { keeper, calls } = rig([lower, upper({ links: links(null) })]);
    await keeper.retargetNotes(new BoardIndex([lower, upper({ links: links(null) })], MACHINE));
    expect(calls[0]?.requestId).toBe('stack-retarget:F2:F1:https://github.com/o/r/pull/1');
    expect(calls[0]?.request).toEqual({ action: 'note', text: 'Retarget its PR onto main: &F1 merged.' });
  });

  test.each([
    ['the task below has not merged', merged({ links: links('b', pr(1)) }), upper()],
    [
      'the row was freed',
      merged(),
      upper({ dependsOn: [row('F1', stackNote('main'), { freedAt: '2026-12-01T00:00:00.000Z' })] }),
    ],
    [
      'the row was overridden',
      merged(),
      upper({
        dependsOn: [
          row('F1', stackNote('main'), { override: { by: 'owner', reason: 'go', at: '2026-12-01T00:00:00.000Z' } }),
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
