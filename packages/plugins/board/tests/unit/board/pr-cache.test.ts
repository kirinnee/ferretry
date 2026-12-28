import { describe, it } from 'bun:test';
import type { Task, PrLink, ReleasedIn } from '../../../contract/index.ts';
import should from 'should';
import { samePr } from '../../../contract/pr-selection.ts';
import {
  applyPrUpdate,
  BoardError,
  BoardIndex,
  BoardService,
  type TaskContext,
  PR_POLL_LABEL_REFRESH_MS,
  type PrObservation,
  type PrUpdate,
} from '../../../daemon/lib/board/index.ts';
import { cachedElsewhere } from '../../../daemon/lib/board/task-actions.ts';
import { boardTask, MemoryBoardStore, NOW, PROJECT, world } from './support.ts';

const URL = 'https://github.com/kirinnee/ferretry/pull/940';
const SHA = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const PUSHED = 'd'.repeat(40);
const MERGED_AT = '2026-10-30T09:00:00Z';
const RELEASE: ReleasedIn = { version: '4.110.0', tag: 'v4.110.0', at: '2026-10-30T09:30:00Z' };

const link = (overrides: Partial<PrLink> = {}): PrLink => ({
  url: URL,
  number: 940,
  repo: 'kirinnee/ferretry',
  state: 'unknown',
  draft: false,
  checks: 'none',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: null,
  ...overrides,
});

const observed = (overrides: Partial<PrObservation> = {}): PrObservation => ({
  url: URL,
  state: 'open',
  draft: false,
  checks: 'pending',
  mergedAt: null,
  mergeSha: null,
  ...overrides,
});

const merged = (overrides: Partial<PrObservation> = {}): PrObservation =>
  observed({ state: 'merged', mergedAt: MERGED_AT, mergeSha: SHA, checks: 'passing', ...overrides });

const update = (overrides: Partial<PrUpdate> = {}): PrUpdate => ({
  link: [],
  observed: [],
  releases: [],
  ...overrides,
});

const withPr = (pr: Partial<PrLink>, overrides: Partial<Task> = {}): Task =>
  boardTask({
    laneId: 'implement',
    links: { prs: [link(pr)], branch: null, commits: [], docs: [] },
    ...overrides,
  });

const context = (subject: Task, overrides: Partial<TaskContext> = {}): TaskContext => ({
  now: NOW,
  actor: { kind: 'daemon' },
  standing: 'daemon',
  index: new BoardIndex([subject], 'machine-1'),
  ...overrides,
});

const apply = (subject: Task, change: Partial<PrUpdate>, overrides: Partial<TaskContext> = {}) =>
  applyPrUpdate(subject, update(change), context(subject, overrides));

const notes = (subject: Task | null) =>
  (subject?.history ?? []).flatMap(event => (event.type === 'note' ? [event.text] : []));

describe('samePr', () => {
  it('should match one PR in any case of its owner and repository, and nothing that is not a PR URL', () => {
    should(samePr(URL, 'https://github.com/KirinNee/Ferretry/pull/940')).be.true();
    should(samePr(URL, 'https://github.com/kirinnee/ferretry/pull/941')).be.false();
    should(samePr(URL, 'https://github.com/kirinnee/other/pull/940')).be.false();
    should(samePr(URL, 'not a url')).be.false();
  });
});

describe('applyPrUpdate', () => {
  it('should refuse anyone but the daemon', () => {
    const subject = withPr({});
    should(() =>
      apply(subject, {}, { standing: 'owner', actor: { kind: 'ferret', name: 'lead', ferret: 'lead' } }),
    ).throw(BoardError);
  });

  it('should change nothing when the poll learned nothing', () => {
    should(apply(withPr({}), {})).deepEqual({ task: null, nudges: [] });
    const fresh = withPr({ state: 'open', checks: 'pending', polledAt: NOW }, { laneId: 'built' });
    should(apply(fresh, { observed: [observed()] }).task).be.null();
  });

  it('should cache what a PR changed at its head, keep it for that same commit, and replace it when a poll can say', () => {
    const open = withPr({ state: 'open', checks: 'passing', polledAt: NOW }, { laneId: 'built' });
    const read = apply(open, { observed: [observed({ changes: 'docs-tests', headSha: HEAD })] });
    should(read.task?.links.prs[0]).match({ changes: 'docs-tests', changesRevision: HEAD });
    // A poll that could not read the files leaves what the cache has, for the very same head commit.
    const kept = withPr(
      { state: 'open', checks: 'passing', polledAt: NOW, changes: 'docs-tests', changesRevision: HEAD },
      { laneId: 'built' },
    );
    should(
      apply(kept, { observed: [observed({ checks: 'failing', headSha: HEAD })] }).task?.links.prs[0]?.changes,
    ).equal('docs-tests');
    // A poll that read them again writes what it saw: more commits can turn docs into code.
    should(apply(kept, { observed: [observed({ changes: 'code', headSha: PUSHED })] }).task?.links.prs[0]).match({
      changes: 'code',
      changesRevision: PUSHED,
    });
    // Nothing else changed and nothing was read: the task is not written.
    should(apply(kept, { observed: [observed({ checks: 'passing', headSha: HEAD })] }).task).be.null();
    // Learning it alone is a change worth writing.
    const unread = withPr({ state: 'open', checks: 'passing', polledAt: NOW }, { laneId: 'built' });
    should(
      apply(unread, { observed: [observed({ checks: 'passing', changes: 'code', headSha: HEAD })] }).task,
    ).not.be.null();
  });

  it('should cache the head and base branch of a PR, keep them when a poll does not say, and write a change of base', () => {
    const open = withPr({ state: 'open', checks: 'passing', polledAt: NOW }, { laneId: 'built' });
    const read = apply(open, { observed: [observed({ headRef: 'feature/a', baseRef: 'main' })] });
    should(read.task?.links.prs[0]).match({ headRefName: 'feature/a', baseRefName: 'main' });
    const kept = withPr(
      { state: 'open', checks: 'passing', polledAt: NOW, headRefName: 'feature/a', baseRefName: 'main' },
      { laneId: 'built' },
    );
    // A poll that named neither leaves what the cache has; the same names write nothing.
    should(apply(kept, { observed: [observed({ checks: 'failing' })] }).task?.links.prs[0]).match({
      headRefName: 'feature/a',
      baseRefName: 'main',
    });
    should(
      apply(kept, { observed: [observed({ checks: 'passing', headRef: 'feature/a', baseRef: 'main' })] }).task,
    ).be.null();
    // A retarget moves the base, and that alone is written.
    should(
      apply(kept, { observed: [observed({ checks: 'passing', headRef: 'feature/a', baseRef: 'develop' })] }).task?.links
        .prs[0]?.baseRefName,
    ).equal('develop');
    // Whether that is the default branch goes with the branch: a retarget nobody could place forgets it.
    const main = withPr(
      { state: 'open', checks: 'passing', polledAt: NOW, baseRefName: 'main', intoDefault: true },
      { laneId: 'built' },
    );
    const after = (facts: Parameters<typeof observed>[0]) =>
      apply(main, { observed: [observed({ checks: 'failing', ...facts })] }).task?.links.prs[0]?.intoDefault;
    should(after({})).be.true();
    should(after({ baseRef: 'main' })).be.true();
    should(after({ baseRef: 'feat/x' })).be.undefined();
    should(after({ baseRef: 'feat/x', intoDefault: false })).be.false();
    should(
      apply(main, { observed: [observed({ checks: 'passing', baseRef: 'main', intoDefault: true })] }).task,
    ).be.null();
  });

  it('should drop a kept kind when a poll that cannot read the files sees another commit, or no commit at all', () => {
    const kept = withPr(
      { state: 'open', checks: 'passing', polledAt: NOW, changes: 'docs-tests', changesRevision: HEAD },
      { laneId: 'built' },
    );
    // Code was pushed: the docs-only reading no longer describes the PR.
    const pushed = apply(kept, { observed: [observed({ checks: 'passing', headSha: PUSHED })] }).task?.links.prs[0];
    should(pushed?.changes).be.undefined();
    should(pushed?.changesRevision).be.undefined();
    // GitHub named no commit: the kind cannot be tied to one, so it goes.
    should(apply(kept, { observed: [observed({ checks: 'passing' })] }).task?.links.prs[0]?.changes).be.undefined();
    // A link cached before commits were kept has a kind bound to nothing: it goes when the files cannot be read.
    const legacy = withPr(
      { state: 'open', checks: 'passing', polledAt: NOW, changes: 'docs-tests' },
      { laneId: 'built' },
    );
    should(
      apply(legacy, { observed: [observed({ checks: 'passing', headSha: HEAD })] }).task?.links.prs[0]?.changes,
    ).be.undefined();
  });

  it('should treat docs-only while open, then code added, then merged with unreadable files, as unknown', () => {
    // Poll 1: open, docs only, at HEAD.
    const open = withPr({ state: 'open', checks: 'passing', polledAt: NOW }, { laneId: 'built' });
    const first = apply(open, { observed: [observed({ checks: 'passing', changes: 'docs-tests', headSha: HEAD })] });
    // Poll 2: code was added; the files could not be read.
    const second = apply(first.task ?? open, { observed: [observed({ checks: 'passing', headSha: PUSHED })] });
    // Poll 3: merged; the files still could not be read.
    const last = apply(second.task ?? open, { observed: [merged({ headSha: PUSHED })] });
    const link = last.task?.links.prs[0];
    should(link?.state).equal('merged');
    should(link?.changes).be.undefined();
  });

  it('should keep a merged PR’s kind for its merge commit and drop it for another', () => {
    const readMerged = withPr(
      {
        state: 'merged',
        checks: 'passing',
        polledAt: NOW,
        mergedAt: MERGED_AT,
        mergeSha: SHA,
        changes: 'docs-tests',
        changesRevision: SHA,
      },
      { laneId: 'built' },
    );
    should(apply(readMerged, { observed: [merged({ checks: 'failing' })] }).task?.links.prs[0]?.changes).equal(
      'docs-tests',
    );
    const other = 'c'.repeat(40);
    should(apply(readMerged, { observed: [merged({ mergeSha: other })] }).task?.links.prs[0]?.changes).be.undefined();
  });

  it('should learn when a cached PR was opened without changing anything else, and keep it when GitHub says nothing', () => {
    const subject = withPr({ state: 'open', checks: 'pending', polledAt: NOW }, { laneId: 'built' });
    const learned = apply(subject, { observed: [observed({ createdAt: '2026-10-30T08:00:00Z' })] }).task;
    should(learned?.links.prs[0]?.createdAt).equal('2026-10-30T08:00:00Z');
    const kept = apply(learned as Task, { observed: [observed()] }).task;
    should(kept).be.null();
  });

  it('should not cache a release for a PR that is not merged', () => {
    should(apply(withPr({}), { releases: [{ url: URL, releasedIn: RELEASE }] }).task).be.null();
    const open = withPr({ state: 'open', checks: 'pending', polledAt: NOW }, { laneId: 'built' });
    should(apply(open, { observed: [observed()], releases: [{ url: URL, releasedIn: RELEASE }] }).task).be.null();
  });

  it('should refresh an unchanged PR label only once it is old, and leave an unobserved one alone', () => {
    const old = new Date(Date.parse(NOW) - PR_POLL_LABEL_REFRESH_MS).toISOString();
    const stale = withPr({ state: 'open', checks: 'pending', polledAt: old }, { laneId: 'built' });
    const { task } = apply(stale, { observed: [observed()] });
    should(task?.links.prs[0]?.polledAt).equal(NOW);
    should(task?.history).have.length(1);
    should(apply(stale, {}).task).be.null();
  });

  it('should not rewrite a merged or closed PR just to refresh its label, but still record a release it learns', () => {
    const old = new Date(Date.parse(NOW) - 2 * PR_POLL_LABEL_REFRESH_MS).toISOString();
    const mergedLink = { state: 'merged' as const, mergedAt: MERGED_AT, mergeSha: SHA, checks: 'passing' as const };
    const awaiting = withPr({ ...mergedLink, polledAt: old }, { laneId: 'built' });
    should(apply(awaiting, { observed: [merged()] }).task).be.null();
    const closed = withPr({ state: 'closed', polledAt: old }, { laneId: 'built' });
    should(apply(closed, { observed: [observed({ state: 'closed', checks: 'none' })] }).task).be.null();
    const released = apply(awaiting, {
      observed: [merged()],
      releases: [{ url: URL, releasedIn: RELEASE }],
    }).task;
    should(released?.links.prs[0]?.releasedIn).deepEqual(RELEASE);
    should(released?.links.prs[0]?.polledAt).equal(NOW);
  });

  it('should link a PR found by a rule under the version of the spec that stands, and under none for a task with no spec', () => {
    const found = { link: [{ url: URL, because: "its head branch is the task's branch" }], observed: [observed()] };
    const withSpec = boardTask({
      laneId: 'implement',
      work: { kind: 'make', stage: 'work', spec: { version: 3, bytes: 0 } },
    });

    should(apply(withSpec, found).task?.links.prs[0]?.specVersion).equal(3);
    should(apply(boardTask({ laneId: 'implement' }), found).task?.links.prs[0]?.specVersion).equal(undefined);
  });
});

describe('a link a rule found that is not a pull request URL', () => {
  it('should link nothing and note nothing', () => {
    const found = { link: [{ url: 'https://example.com/not-a-pull', because: 'a rule said so' }] };
    const outcome = apply(boardTask({ laneId: 'implement' }), found);
    should(outcome.task?.links.prs ?? []).be.empty();
    should(notes(outcome.task).filter(text => text.includes('linked automatically'))).be.empty();
  });
});

describe('cachedElsewhere: what a newly linked PR is seeded from', () => {
  const holding = (id: string, pr: Partial<PrLink>): Task =>
    boardTask({
      id,
      links: {
        prs: [link({ state: 'merged', mergedAt: MERGED_AT, mergeSha: SHA, ...pr })],
        branch: null,
        commits: [],
        docs: [],
      },
    });
  const seed = (...cards: readonly Task[]) => cachedElsewhere(URL, new BoardIndex(cards, 'machine-1'));

  it('should take a look that knows the release over a fresher one that does not', () => {
    // Arrange — a shipped PR is no longer relabelled, so the look holding its release can be the older one
    const released = holding('F2', { releasedIn: RELEASE, polledAt: '2026-10-30T08:00:00.000Z' });
    const fresher = holding('F3', { releasedIn: null, polledAt: '2026-10-30T09:59:00.000Z' });

    // Act
    const seeded = seed(released, fresher);

    // Assert
    should(seeded?.releasedIn).eql(RELEASE);
  });

  it('should take a merged look over a fresher open one, and the freshest of two equally far along', () => {
    const open = holding('F2', { state: 'open', mergedAt: null, mergeSha: null, polledAt: '2026-10-30T09:59:00.000Z' });
    const older = holding('F3', { polledAt: '2026-10-30T08:00:00.000Z' });
    const newer = holding('F4', { polledAt: '2026-10-30T09:00:00.000Z' });

    should(seed(open, older)?.state).equal('merged');
    should(seed(older, newer)?.polledAt).equal('2026-10-30T09:00:00.000Z');
  });
});

describe('BoardService.recordPullRequests', () => {
  it('should write the card once as the daemon and publish board.changed, handing the nudges back', async () => {
    const ports = world({
      store: new MemoryBoardStore([withPr({ state: 'open', polledAt: NOW }, { laneId: 'built' })]),
    });
    const service = new BoardService(ports);
    const outcome = await service.recordPullRequests('F1', update({ observed: [observed({ state: 'closed' })] }));
    should(outcome.nudges).have.length(1);
    should(ports.store.writes).have.length(1);
    should(ports.changes.events).deepEqual([{ ferret: 'lead', event: { projectId: PROJECT, taskIds: ['F1'] } }]);
  });

  it('should write nothing and publish nothing when nothing changed', async () => {
    const ports = world({ store: new MemoryBoardStore([withPr({})]) });
    const outcome = await new BoardService(ports).recordPullRequests('F1', update());
    should(outcome).deepEqual({ task: null, nudges: [] });
    should(ports.store.writes).be.empty();
    should(ports.changes.events).be.empty();
  });

  it('should refuse a card that is not there', async () => {
    await should(new BoardService(world()).recordPullRequests('F9', update())).be.rejectedWith(BoardError);
  });
});

describe('applyPrUpdate: a revised spec keeps its branch’s open PR (re-association)', () => {
  const v2 = (prs: PrLink[], branch: string | null = 'feat/x'): Task =>
    boardTask({
      laneId: 'implement',
      work: { kind: 'make', stage: 'work', spec: { version: 2, bytes: 0 } },
      links: { prs, branch, commits: [], docs: [] },
    });
  const found = {
    link: [{ url: URL, because: "its head branch feat/x is the task's branch" }],
    observed: [observed()],
  };

  it('should link the kept branch’s open PR again under the spec that stands, keep the old row, and say so once', () => {
    const { task } = apply(v2([link({ specVersion: 1, state: 'open' })]), found);

    should(task?.links.prs.map(pr => pr.specVersion)).deepEqual([1, 2]);
    should(notes(task).join('\n')).match(/linked again automatically for spec version 2/u);
    should((apply(task as Task, found).task ?? (task as Task)).links.prs).have.length(2);
  });

  it('should leave a merged PR, another branch’s PR and a task with no kept branch where they are', () => {
    const mergedOld = link({ specVersion: 1, state: 'merged', mergedAt: MERGED_AT, mergeSha: SHA, checks: 'passing' });
    should(apply(v2([mergedOld]), found).task?.links.prs.map(pr => pr.specVersion)).deepEqual([1]);
    should(
      apply(v2([link({ specVersion: 1, state: 'open', headRefName: 'feat/other' })]), found).task?.links.prs,
    ).have.length(1);
    should(apply(v2([link({ specVersion: 1, state: 'open' })], null), found).task?.links.prs).have.length(1);
  });

  it('should refresh both rows from a poll, and let only the live row nudge or move the task', () => {
    const both = v2([link({ specVersion: 1, state: 'open' }), link({ specVersion: 2, state: 'open' })]);
    const polled = apply(both, { observed: [observed({ checks: 'passing' })] }).task;
    should(polled?.links.prs.map(pr => pr.checks)).deepEqual(['passing', 'passing']);
    // An older version's PR that closes unmerged or goes red says nothing about the spec that stands.
    const old = v2([link({ specVersion: 1, state: 'open', checks: 'passing' })]);
    const closed = apply(old, { observed: [observed({ state: 'closed', checks: 'none' })] });
    should(notes(closed.task)).deepEqual([]);
    should(closed.nudges).deepEqual([]);
    const red = apply(old, { observed: [observed({ checks: 'failing' })] });
    should(red.nudges).deepEqual([]);
  });
});

describe('BoardService.recordPullRequests: what one write reads of the board', () => {
  /** A store that counts the whole-board scans (`read`) a write makes. */
  class CountingStore extends MemoryBoardStore {
    scans = 0;
    override async read(...parameters: Parameters<MemoryBoardStore['read']>): ReturnType<MemoryBoardStore['read']> {
      this.scans += 1;
      return await super.read(...parameters);
    }
  }
  const closed = update({ observed: [observed({ state: 'closed' })] });
  const board = (): CountingStore => {
    const others = Array.from({ length: 200 }, (_, at) => boardTask({ id: `F${at + 10}`, laneId: 'review' }));
    return new CountingStore([withPr({ state: 'open', polledAt: NOW }, { laneId: 'built' }), ...others]);
  };

  it('should scan no board to judge one task, on a board of two hundred', async () => {
    const store = board();
    await new BoardService(world({ store })).githubBatch(
      async batch => await batch.recordPullRequests('F1', closed, undefined, true),
    );
    should(store.scans).equal(0);
    should(store.writes).have.length(1);
  });

  it('should settle the clash queue after the write unless the caller batches it, and once when the batch settles', async () => {
    const settled = board();
    await new BoardService(world({ store: settled })).recordPullRequests('F1', closed);
    should(settled.scans).be.above(0);
    const deferred = board();
    const service = new BoardService(world({ store: deferred }));
    await service.githubBatch(async batch => {
      await batch.recordPullRequests('F1', closed, undefined, true);
      should(deferred.scans).equal(0);
      await batch.settle();
    });
    should(deferred.scans).equal(1);
  });
});
