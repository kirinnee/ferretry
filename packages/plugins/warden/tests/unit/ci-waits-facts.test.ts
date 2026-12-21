import { describe, it } from 'bun:test';
import should from 'should';
import type { BoardApi, PrLink, TaskPage, TaskView } from '@ferretry/plugin-board/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import { ciRunsOf, openPulls, stillFailingOnBase } from '../../daemon/ci-waits.ts';
import type { CiPull } from '../../daemon/lib/ci-waits-service.ts';
import { PROJECT } from '../support/board.ts';
import { check } from '../support/ci.ts';
import { taskView } from './board-fixtures.ts';

const prLink = (number: number, more: Partial<PrLink> = {}): PrLink => ({
  url: `https://github.com/o/r/pull/${number}`,
  number,
  repo: 'o/r',
  state: 'open',
  draft: false,
  checks: 'failing',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: '2026-12-21T00:00:00.000Z',
  baseRefName: 'main',
  ...more,
});

const card = (id: string, prs: PrLink[], more: Partial<TaskView> = {}): TaskView =>
  taskView({ id, links: { prs, branch: null, commits: [], docs: [] }, ...more });

/** A board that answers `pages` in turn, and says what it was asked. */
function board(pages: readonly TaskPage[], fails = false) {
  const asked: unknown[] = [];
  const api = {
    cardsPage: async (query: unknown) => {
      asked.push(query);
      if (fails) throw new Error('board down');
      return pages[asked.length - 1] ?? { cards: [], nextCursor: null };
    },
  } as unknown as BoardApi;
  return { api, asked };
}

describe('the open pull requests the board links', () => {
  it('should be each open one with its holder (the assignee, else the owner), its project, repository and base', async () => {
    // Arrange
    const b = board([
      {
        cards: [
          card(
            'F1',
            [prLink(7), prLink(8, { state: 'merged', mergedAt: '2026-12-20T00:00:00.000Z', mergeSha: 'a'.repeat(40) })],
            {
              assignee: 'builder',
            },
          ),
          card('F2', [prLink(9, { baseRefName: undefined })], { assignee: null }),
        ],
        nextCursor: null,
      },
    ]);

    // Act
    const pulls = await openPulls(b.api);

    // Assert
    should(pulls).eql([
      {
        holder: 'builder',
        project: PROJECT,
        repo: { owner: 'o', name: 'r' },
        number: 7,
        url: 'https://github.com/o/r/pull/7',
        base: 'main',
      },
      {
        holder: 'lead',
        project: PROJECT,
        repo: { owner: 'o', name: 'r' },
        number: 9,
        url: 'https://github.com/o/r/pull/9',
      },
    ]);
    should(b.asked).eql([{ state: 'open', limit: 500 }]);
  });

  it('should count a pull request linked on two cards once, and skip the Unfiled board and a link with no repository', async () => {
    const b = board([
      {
        cards: [
          card('F1', [prLink(7)]),
          card('F2', [prLink(7)]),
          card('F3', [prLink(5)], { projectId: 'unfiled' }),
          card('F4', [prLink(6, { repo: 'noslash' })]),
        ],
        nextCursor: null,
      },
    ]);

    const pulls = await openPulls(b.api);

    should(pulls?.map(each => each.number)).eql([7]);
  });

  it('should read the next page, but only so many of them', async () => {
    const more = (n: number): TaskPage => ({ cards: [card(`F${n}`, [prLink(n)])], nextCursor: `c${n}` });
    const b = board([more(1), more(2), more(3), more(4), more(5)]);

    const pulls = await openPulls(b.api);

    should(pulls?.map(each => each.number)).eql([1, 2, 3, 4]);
    should(b.asked[1]).eql({ state: 'open', limit: 500, cursor: 'c1' });
  });

  it('should be nothing read when Board is off or a page cannot be read', async () => {
    should(await openPulls(undefined)).be.undefined();
    should(await openPulls(board([], true).api)).be.undefined();
  });
});

describe('the checks of a head, through Pulls', () => {
  const pull: CiPull = {
    holder: 'builder',
    project: PROJECT,
    repo: { owner: 'o', name: 'r' },
    number: 7,
    url: 'https://github.com/o/r/pull/7',
  };

  it("should be Pulls' own answer for the project and repository of the pull request", async () => {
    const calls: unknown[] = [];
    const port = {
      ciRuns: async (...args: unknown[]) => {
        calls.push(args);
        return { kind: 'read', sha: 'a'.repeat(40), checks: [] };
      },
    } as unknown as PullsApi;

    const answer = await ciRunsOf(() => port)(pull, { branch: 'main' });

    should(answer).eql({ kind: 'read', sha: 'a'.repeat(40), checks: [] });
    should(calls).eql([[PROJECT, { owner: 'o', name: 'r' }, { branch: 'main' }]]);
  });

  it('should not have answered when Pulls is off', async () => {
    should(await ciRunsOf(() => undefined)(pull, { pr: 7 })).eql({ kind: 'unknown', why: 'Pulls is off' });
  });
});

describe('whether a base still fails the check, at the moment of delivery', () => {
  const still = { project: PROJECT, repo: { owner: 'o', name: 'r' }, base: 'main', sha: 'b'.repeat(40), check: 'unit' };
  const answering = (answer: unknown): (() => PullsApi) => {
    const calls: unknown[] = [];
    const port = {
      ciRuns: async (...args: unknown[]) => {
        calls.push(args);
        return answer;
      },
    } as unknown as PullsApi;
    return Object.assign(() => port, { calls });
  };

  it('should be no for a base that moved on: the report is about an older head', async () => {
    const pulls = answering({ kind: 'read', sha: 'c'.repeat(40), checks: [check('unit', 'failed')] });

    should(await stillFailingOnBase(pulls)(still)).be.false();
  });

  it('should be yes only on a complete read of the base that names the check failed', async () => {
    const pulls = answering({ kind: 'read', sha: 'b'.repeat(40), checks: [check('unit', 'failed')] });

    should(await stillFailingOnBase(pulls)(still)).be.true();
    should((pulls as unknown as { calls: unknown[] }).calls).eql([
      [PROJECT, { owner: 'o', name: 'r' }, { branch: 'main' }],
    ]);
  });

  it('should be no for a green base, a read that did not answer, and Pulls being off', async () => {
    should(
      await stillFailingOnBase(answering({ kind: 'read', sha: 'b'.repeat(40), checks: [check('unit', 'passed')] }))(
        still,
      ),
    ).be.false();
    should(await stillFailingOnBase(answering({ kind: 'unknown', why: 'paused' }))(still)).be.false();
    should(await stillFailingOnBase(() => undefined)(still)).be.false();
  });
});
