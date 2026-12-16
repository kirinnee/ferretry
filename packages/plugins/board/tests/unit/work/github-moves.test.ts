import { describe, it } from 'bun:test';
import should from 'should';
import { type PrLink, type Task, type TaskId, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import { asksMergedGreen, githubMoved } from '../../../daemon/lib/work/github-moves.ts';
import { NOW } from '../../support/board.ts';
import { workTask, workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const SPEC = [
  '# Make spec',
  '',
  '## Goal',
  '',
  'Ship it.',
  '',
  '## Built check',
  '',
  '<!-- the command that says it is built -->',
  'The change is merged green.',
  '',
  '## Proven check',
  '',
  'none',
].join('\n');

const pr = (overrides: Partial<PrLink> = {}): PrLink => ({
  url: 'https://github.com/o/r/pull/1',
  number: 1,
  repo: 'o/r',
  state: 'merged',
  draft: false,
  checks: 'passing',
  mergedAt: NOW,
  mergeSha: 'a'.repeat(40),
  releasedIn: null,
  polledAt: NOW,
  ...overrides,
});

const makeTask = (work: Partial<WorkBlock> = {}, prs: readonly PrLink[] = [pr()], spec = SPEC): Task => {
  const base = workTask(
    { kind: 'make', stage: 'work', triage: triage(), spec: workSpecOf({ version: 1, markdown: spec }), ...work },
    {},
  );
  return { ...base, links: { ...base.links, prs: [...prs] } };
};

const context = { now: NOW, actor: { kind: 'daemon' } as const };
const moved = (task: Task, applied: { task: Task | null } = { task: null }) =>
  githubMoved(task, { ...applied, nudges: [] }, context);

describe('asksMergedGreen', () => {
  it('should read the phrase from the Built check section only, ignoring comments', () => {
    // Arrange
    const elsewhere = SPEC.replace('The change is merged green.', 'Run the suite.').replace('none', 'merged green');
    const commented = SPEC.replace('The change is merged green.', '<!-- merged green -->\nRun the suite.');

    // Act / Assert
    should(asksMergedGreen(SPEC)).equal(true);
    should(asksMergedGreen(elsewhere)).equal(false);
    should(asksMergedGreen(commented)).equal(false);
    should(asksMergedGreen(undefined)).equal(false);
    should(asksMergedGreen('## BUILT CHECK ##\nMerged Green')).equal(true);
  });
});

describe('githubMoved', () => {
  it('should move a make task at work to built when every PR is merged green and the spec asks for it', () => {
    // Arrange
    const task = makeTask();

    // Act
    const outcome = moved(task);

    // Assert
    const next = outcome.task;
    should(next?.work?.stage).equal('built');
    should(next?.work?.milestones).deepEqual({ builtAt: NOW });
    should(next?.laneId).equal('built');
    should(next?.history.at(-1)).containEql({ type: 'staged', from: 'work', to: 'built', lane: 'built' });
    should(next?.history.at(-1)?.actor).deepEqual({ kind: 'daemon' });
  });

  it('should build on the task the watcher already changed, and keep what the watcher decided', () => {
    // Arrange
    const task = makeTask();
    const noted = { ...task, title: 'changed by the watcher' };

    // Act
    const outcome = githubMoved(task, { task: noted, nudges: [{ reason: 'ci-failing', message: 'x' }] }, context);

    // Assert
    should(outcome.task?.title).equal('changed by the watcher');
    should(outcome.task?.work?.stage).equal('built');
    should(outcome.nudges.length).equal(1);
  });

  it('should leave the outcome alone unless all of it holds', () => {
    // Arrange
    const cases: readonly Task[] = [
      makeTask({}, [pr({ checks: 'failing' })]),
      makeTask({}, [pr({ checks: 'pending' })]),
      makeTask({}, [pr({ state: 'open', mergedAt: null, mergeSha: null })]),
      makeTask({}, [pr(), pr({ url: 'https://github.com/o/r/pull/2', number: 2, state: 'open' })]),
      makeTask({}, []),
      makeTask({}, [pr()], SPEC.replace('merged green', 'run the suite')),
      makeTask({ spec: undefined }),
      makeTask({ stage: 'spec' }),
      makeTask({ stage: 'parked', resumeTo: 'work' }),
      makeTask({ kind: 'act' }),
    ];

    // Act
    const results = cases.map(task => moved(task).task);

    // Assert
    should(results).deepEqual(cases.map(() => null));
  });

  it('should let go of a PR closed without merging, so the rest decides', () => {
    // Arrange
    const task = makeTask({}, [pr({ state: 'closed', mergedAt: null, mergeSha: null }), pr({ number: 3, url: 'u3' })]);

    // Act / Assert
    should(moved(task).task?.work?.stage).equal('built');
  });

  it('should not move a task that has no work block', () => {
    // Arrange
    const legacy = { ...makeTask(), work: undefined } as Task;

    // Act / Assert
    should(moved(legacy).task).equal(null);
  });
});

describe('the watcher write', () => {
  const update = (checks: PrLink['checks']) => ({
    link: [],
    observed: [
      {
        url: 'https://github.com/o/r/pull/1',
        state: 'merged' as const,
        draft: false,
        checks,
        mergedAt: NOW,
        mergeSha: 'a'.repeat(40),
      },
    ],
    releases: [],
    runningVersion: null,
  });
  const open = (): Task => makeTask({}, [pr({ state: 'open', checks: 'pending', mergedAt: null, mergeSha: null })]);

  it('should move the task in the same write that records the merge, once', async () => {
    // Arrange
    const world = workWorld([open()]);

    // Act
    const outcome = await world.board.recordPullRequests('F1' as TaskId, update('passing'));
    const again = await world.board.recordPullRequests('F1' as TaskId, update('passing'));

    // Assert
    const task = world.store.cards.get('F1' as TaskId);
    should(outcome.task?.work?.stage).equal('built');
    should(task?.work?.stage).equal('built');
    should(task?.links.prs[0]?.state).equal('merged');
    should(task?.history.filter(event => event.type === 'staged').length).equal(1);
    should(again.task).equal(null);
  });

  it('should record the merge and leave the stage while the checks are not green', async () => {
    // Arrange
    const world = workWorld([open()]);

    // Act
    await world.board.recordPullRequests('F1' as TaskId, update('failing'));

    // Assert
    const task = world.store.cards.get('F1' as TaskId);
    should(task?.work?.stage).equal('work');
    should(task?.links.prs[0]?.state).equal('merged');
  });
});
