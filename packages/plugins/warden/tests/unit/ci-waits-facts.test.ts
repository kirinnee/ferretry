import { describe, it } from 'bun:test';
import should from 'should';
import type { BoardApi, PrLink, TaskPage, TaskView } from '@ferretry/plugin-board/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import { builderSender, ciRunsOf, openPulls } from '../../daemon/ci-waits.ts';
import type { CiPull } from '../../daemon/lib/ci-waits-service.ts';
import { PROJECT } from '../support/board.ts';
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
    should(pulls?.pulls).eql([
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

    should(pulls?.pulls.map(each => each.number)).eql([7]);
  });

  it('should read one pull request linked under two spellings of its repository once, in lower case (r13)', async () => {
    const b = board([
      {
        cards: [
          card('F1', [prLink(7, { url: 'https://github.com/O/R/pull/7', repo: 'O/R' })], { assignee: 'first' }),
          card('F2', [prLink(7)], { assignee: 'second' }),
        ],
        nextCursor: null,
      },
    ]);

    const pulls = await openPulls(b.api);

    should(pulls?.pulls).have.length(1);
    should(pulls?.pulls[0]).containDeep({ holder: 'first', repo: { owner: 'o', name: 'r' }, number: 7 });
  });

  it('should read the next page, but only so many of them', async () => {
    const more = (n: number): TaskPage => ({ cards: [card(`F${n}`, [prLink(n)])], nextCursor: `c${n}` });
    const b = board([more(1), more(2), more(3), more(4), more(5)]);

    const pulls = await openPulls(b.api);

    should(pulls?.pulls.map(each => each.number)).eql([1, 2, 3, 4]);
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

describe('typing a builder to merge the base, under the episode', () => {
  /** What the Mailbox port saw and answers: `answer` is its reply (or a throw). */
  function port(answer: 'ok' | 'told' | 'refused' | 'unconfirmed' | 'throws' = 'ok') {
    const sent: { ferret: string; caller: unknown; request: unknown }[] = [];
    const api = {
      send: async (ferret: string, caller: unknown, request: unknown) => {
        sent.push({ ferret, caller, request });
        if (answer === 'throws') throw new Error('port down');
        if (answer === 'ok')
          return {
            ok: true,
            value: { ferret, disposition: 'queued', sendId: 's', fate: 'accepted', waitReason: 'typing' },
          };
        const code = { told: 'episode_told', refused: 'send_refused', unconfirmed: 'send_unconfirmed' }[answer];
        return { ok: false, error: { code, message: 'no' } };
      },
    };
    return { api: api as never as Parameters<typeof builderSender>[0], sent };
  }

  it('should send under the episode and the send id, and call a queued answer sent: a waiting notice is never taken back', async () => {
    const m = port('ok');
    should(await builderSender(m.api, async () => undefined)('worker', 'merge', 'sid', 'warden-ci:x')).equal('sent');
    should(m.sent).eql([
      {
        ferret: 'worker',
        caller: { kind: 'warden', episode: 'warden-ci:x' },
        request: { message: 'merge', sendId: 'sid', label: 'action' },
      },
    ]);
  });

  it('should be told when the Mailbox already holds a message of the episode, for this ferret or any other', async () => {
    should(await builderSender(port('told').api, async () => undefined)('worker', 'merge', 'sid', 'e')).equal('told');
  });

  it('should be later, with nothing sent, while a person holds the ferret or the hold cannot be read', async () => {
    for (const held of [async () => 'a person' as string | undefined, async () => Promise.reject(new Error('x'))]) {
      const m = port('ok');
      should(await builderSender(m.api, held)('worker', 'merge', 'sid', 'e')).equal('later');
      should(m.sent).eql([]);
    }
  });

  it("should be later on any other refusal or a throw: whether the episode is spent is the Mailbox's to say next look", async () => {
    for (const answer of ['refused', 'unconfirmed', 'throws'] as const)
      should(await builderSender(port(answer).api, async () => undefined)('worker', 'merge', 'sid', 'e')).equal(
        'later',
      );
  });
});
