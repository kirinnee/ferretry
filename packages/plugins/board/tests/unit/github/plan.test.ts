import { describe, it } from 'bun:test';
import { type TaskActor, type PrLink, UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import should from 'should';
import {
  isIssueCard,
  isLinkable,
  isRefilable,
  isSettled,
  isWatched,
  jittered,
  needsPoll,
  needsPollFor,
  POLL_IDLE_MS,
  POLL_OPEN_MS,
  pollDelay,
  prKey,
  refileTargets,
  repoKey,
  unfiledOnPurpose,
} from '../../../daemon/lib/github/index.ts';
import { taskCategory } from '../../../daemon/lib/board/graph.ts';
import { boardTask, NOW, PROJECT, withHistory } from '../board/support.ts';

const pr = (overrides: Partial<PrLink> = {}): PrLink => ({
  url: 'https://github.com/kirinnee/ferretry/pull/1',
  number: 1,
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

describe('cadence', () => {
  it('should poll about once a minute while a PR is open and every ten minutes otherwise, jittered either way', () => {
    should(pollDelay(true, 0.5)).equal(POLL_OPEN_MS);
    should(pollDelay(false, 0.5)).equal(POLL_IDLE_MS);
    should(jittered(1000, 0)).equal(900);
    should(jittered(1000, 0.999_999)).equal(1100);
  });
});

describe('what is watched', () => {
  it('should poll only what GitHub can still change', () => {
    should(needsPoll(pr())).be.true();
    should(needsPoll(pr({ state: 'open' }))).be.true();
    should(needsPoll(pr({ state: 'merged' }))).be.true();
    should(needsPoll(pr({ state: 'merged', releasedIn: { version: '1.0.0', tag: 'v1.0.0', at: NOW } }))).be.false();
    should(needsPoll(pr({ state: 'closed' }))).be.false();
  });

  it('should keep polling a merged PR of a Work task at work, until the task leaves work', () => {
    // Arrange
    const released = pr({ state: 'merged', releasedIn: { version: '1.0.0', tag: 'v1.0.0', at: NOW } });
    const at = (stage: 'work' | 'built') => boardTask({ work: { kind: 'make', stage } });

    // Act / Assert
    should(needsPollFor(at('work'), released)).be.true();
    should(needsPollFor(at('built'), released)).be.false();
    const waits = (resumeTo: 'work' | 'spec') => boardTask({ work: { kind: 'make', stage: 'stalled', resumeTo } });
    should(needsPollFor(waits('work'), released)).be.true();
    should(needsPollFor(waits('spec'), released)).be.false();
    should(needsPollFor(boardTask(), released)).be.false();
    should(needsPollFor(boardTask(), pr({ state: 'open' }))).be.true();
    should(needsPollFor(at('work'), pr({ state: 'closed' }))).be.false();
  });

  it('should watch open cards, and link only cards that have not shipped', () => {
    should(isWatched(boardTask({ laneId: 'merged' }))).be.true();
    should(isWatched(boardTask({ laneId: 'closed' }))).be.false();
    should(isWatched(boardTask({ dropped: { reason: 'gone', at: NOW } }))).be.false();
    should(isLinkable(boardTask({ laneId: 'doing' }))).be.true();
    should(isLinkable(boardTask({ laneId: 'merged' }))).be.false();
    should(isLinkable(boardTask({ laneId: 'todo', dropped: { reason: 'gone', at: NOW } }))).be.false();
  });

  it('should tell a card made from a GitHub issue by its ask source', () => {
    const from = (source: string) => boardTask({ ask: { text: 'look at it', source } });
    should(isIssueCard(from('https://github.com/o/argon/issues/40'))).be.true();
    should(isIssueCard(from('https://github.com/o/argon/pull/40'))).be.false();
    should(isIssueCard(from('https://github.com/o/argon/issues/40/extra'))).be.false();
    should(isIssueCard(from('session mxr8'))).be.false();
  });

  it('should tell an issue card from a GitHub Enterprise Server by the same shape, and nothing else', () => {
    const from = (source: string) => boardTask({ ask: { text: 'look at it', source } });
    should(isIssueCard(from('https://ghe.example.com/o/argon/issues/40'))).be.true();
    should(isIssueCard(from('https://git.corp.example.net:8443/o/argon/issues/7'))).be.true();
    should(isIssueCard(from('https://ghe.example.com/o/argon/pull/40'))).be.false();
    should(isIssueCard(from('http://ghe.example.com/o/argon/issues/40'))).be.false();
    should(isIssueCard(from('https://ghe.example.com/o/argon/issues/0'))).be.false();
    should(isIssueCard(from('https://ghe.example.com/argon/issues/40'))).be.false();
    should(isIssueCard(from('https://-bad.example.com/o/argon/issues/40'))).be.false();
  });

  it('should settle a to-test card once every PR it links is final, and never one still waiting on its release', () => {
    const released = { version: '1.0.0', tag: 'v1.0.0', at: NOW };
    const links = (...prs: PrLink[]) => ({ prs, branch: null, commits: [], docs: [] });
    const final = pr({ state: 'merged', releasedIn: released });

    should(isSettled(boardTask({ laneId: 'tested', links: links(final) }))).be.true();
    should(isSettled(boardTask({ laneId: 'tested', links: links(final, pr({ state: 'closed' })) }))).be.true();
    should(isSettled(boardTask({ laneId: 'tested', links: links(final, pr({ state: 'open' })) }))).be.false();
    should(isSettled(boardTask({ laneId: 'tested', links: links(pr({ state: 'merged' })) }))).be.false();
    // A shipped card is moved on by the running version reaching its release, so it stays watched.
    should(isSettled(boardTask({ laneId: 'merged', links: links(final) }))).be.false();
    should(isSettled(boardTask({ laneId: 'implement', links: links(final) }))).be.false();
  });

  it('should read a Work task by its Work lane, whatever lanes its board has', () => {
    // Arrange
    const at = (stage: 'work' | 'built' | 'done') => boardTask({ assignee: 'lead', work: { kind: 'make', stage } });

    // Act / Assert
    should(taskCategory(at('work'))).equal('active');
    should(taskCategory(at('built'))).equal('shipped');
    should(taskCategory(at('done'))).equal('closed');
    should(isWatched(at('done'))).be.false();
  });

  it('should key repositories and PRs without case', () => {
    should(repoKey('KirinNee/Ferretry')).equal('kirinnee/ferretry');
    should(prKey('KirinNee/Ferretry', 7)).equal('github.com/kirinnee/ferretry#7');
  });
});

describe('refileTargets', () => {
  const owners = new Map([['kirinnee/ferretry', { id: PROJECT, name: 'Ferretry' }]]);
  const unfiled = (overrides = {}) =>
    boardTask({
      projectId: UNFILED_PROJECT_ID,
      laneId: 'doing',
      createdAt: NOW,
      links: { prs: [pr({ repo: 'KirinNee/Ferretry' })], branch: null, commits: [], docs: [] },
      ...overrides,
    });
  const refiledToUnfiled = (actor: TaskActor) => {
    const back = unfiled();
    return withHistory(back, [
      ...back.history,
      {
        seq: 2,
        at: NOW,
        actor,
        type: 'refiled' as const,
        fromProject: PROJECT,
        toProject: UNFILED_PROJECT_ID,
        toLane: 'new',
        reason: null,
      },
    ]);
  };

  it('should refile an Unfiled card to the project that owns its PR at once, however new it is', () => {
    const [target] = refileTargets([unfiled()], owners);
    should(target?.projectId).equal(PROJECT);
    should(target?.reason).equal("&F1's PR #1 is in KirinNee/Ferretry, which Ferretry owns");
  });

  it('should leave a card that is filed, closed, dropped, without a PR, or whose repository no project owns', () => {
    const cases = [
      boardTask({ links: { prs: [pr()], branch: null, commits: [], docs: [] } }),
      unfiled({ laneId: 'closed' }),
      unfiled({ dropped: { reason: 'not needed', at: NOW } }),
      unfiled({ links: { prs: [], branch: null, commits: [], docs: [] } }),
      unfiled({ links: { prs: [pr({ repo: 'someone/else' })], branch: null, commits: [], docs: [] } }),
    ];
    should(refileTargets(cases, owners)).be.empty();
  });

  it('should leave a card someone put on the Unfiled board on purpose, but not one the daemon put there', () => {
    should(unfiledOnPurpose(refiledToUnfiled({ kind: 'owner' }))).be.true();
    should(refileTargets([refiledToUnfiled({ kind: 'owner' })], owners)).be.empty();
    should(refileTargets([refiledToUnfiled({ kind: 'ferret', name: 'lead', ferret: 'lead' })], owners)).be.empty();
    should(unfiledOnPurpose(refiledToUnfiled({ kind: 'daemon' }))).be.false();
    should(refileTargets([refiledToUnfiled({ kind: 'daemon' })], owners)).have.length(1);
    should(isRefilable(unfiled())).be.true();
  });
});

describe('refileTargets: the PRs of the spec that stands decide the project', () => {
  const owners = new Map([
    ['kirinnee/ferretry', { id: PROJECT, name: 'Ferretry' }],
    ['o/old', { id: 'old-project' as typeof PROJECT, name: 'Old' }],
  ]);
  const revised = (prs: PrLink[]) =>
    boardTask({
      projectId: UNFILED_PROJECT_ID,
      laneId: 'doing',
      createdAt: NOW,
      work: { kind: 'make', stage: 'work', spec: { version: 2, bytes: 0 } },
      links: { prs, branch: null, commits: [], docs: [] },
    });

  it('should choose the current PR’s project over an older version’s, and none when only older PRs are linked', () => {
    const older = pr({ repo: 'o/old', number: 7, url: 'https://github.com/o/old/pull/7', specVersion: 1 });
    const current = pr({ specVersion: 2 });

    should(refileTargets([revised([older, current])], owners)[0]?.projectId).equal(PROJECT);
    should(refileTargets([revised([older])], owners)).deepEqual([]);
  });
});
