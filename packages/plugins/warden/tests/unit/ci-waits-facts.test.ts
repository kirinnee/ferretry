import { describe, it } from 'bun:test';
import should from 'should';
import type { BoardApi, PrLink, TaskPage, TaskView } from '@ferretry/plugin-board/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import { builderSender, ciRunsOf, openPulls, stillTrueOf } from '../../daemon/ci-waits.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { session } from './sweep-harness.ts';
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

const view = (id: string, status: 'running' | 'stopped'): WardenSessionView => session({ id, status });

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
          card('F2', [prLink(9, { baseRefName: undefined })]),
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

describe('whether a CI report is still true, at the moment of delivery', () => {
  const BASE = 'b'.repeat(40);
  const HEAD = 'a'.repeat(40);
  const repo = { owner: 'o', name: 'r' };
  const baseStill = { kind: 'base', project: PROJECT, repo, base: 'main', sha: BASE, check: 'unit' } as const;
  const conflictStill = { kind: 'conflict', project: PROJECT, repo, pr: 7, sha: HEAD, holder: 'worker' } as const;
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
  const dirty = (more: Record<string, unknown> = {}) => ({
    kind: 'read',
    sha: HEAD,
    checks: [],
    pull: { mergeState: 'dirty', seen: false, ...more },
  });
  const fleet = (status: 'running' | 'stopped') => [view('worker', status)];

  it('should be yes for a base only on a complete read of the SAME head that names the check failed', async () => {
    const pulls = answering({ kind: 'read', sha: BASE, checks: [check('unit', 'failed')] });

    should(await stillTrueOf(pulls)(baseStill, [])).be.true();
    should((pulls as unknown as { calls: unknown[] }).calls).eql([[PROJECT, repo, { branch: 'main' }]]);
  });

  it('should be no for a base that moved on, is green, did not answer, or Pulls being off', async () => {
    const read = (sha: string, status: 'failed' | 'passed') => ({ kind: 'read', sha, checks: [check('unit', status)] });

    should(await stillTrueOf(answering(read('c'.repeat(40), 'failed')))(baseStill, [])).be.false();
    should(await stillTrueOf(answering(read(BASE, 'passed')))(baseStill, [])).be.false();
    should(await stillTrueOf(answering({ kind: 'unknown', why: 'paused' }))(baseStill, [])).be.false();
    should(await stillTrueOf(() => undefined)(baseStill, [])).be.false();
  });

  it('should be yes for a conflict only while the same head still conflicts, no CI has begun and the builder is still stopped', async () => {
    const pulls = answering(dirty());

    should(await stillTrueOf(pulls)(conflictStill, fleet('stopped'))).be.true();
    should(await stillTrueOf(pulls)(conflictStill, [])).be.true();
    should((pulls as unknown as { calls: unknown[] }).calls[0]).eql([PROJECT, repo, { pr: 7 }]);
  });

  it('should be no for a conflict whose live base is not the base the notice quoted', async () => {
    const quoted = { ...conflictStill, base: 'main' };
    should(await stillTrueOf(answering(dirty({ base: 'main' })))(quoted, [])).be.true();
    should(await stillTrueOf(answering(dirty({ base: 'develop' })))(quoted, [])).be.false();
    should(await stillTrueOf(answering(dirty()))(quoted, [])).be.false();
    should(await stillTrueOf(answering(dirty({ base: 'main' })))(conflictStill, [])).be.false();
  });

  it('should be no for a conflict when the head moved, CI is running, it is clean or unknown, or the builder is live again', async () => {
    should(await stillTrueOf(answering({ ...dirty(), sha: 'c'.repeat(40) }))(conflictStill, [])).be.false();
    should(await stillTrueOf(answering(dirty({ seen: true })))(conflictStill, [])).be.false();
    should(await stillTrueOf(answering(dirty({ mergeState: 'clean' })))(conflictStill, [])).be.false();
    should(await stillTrueOf(answering(dirty({ mergeState: 'unknown' })))(conflictStill, [])).be.false();
    should(await stillTrueOf(answering({ kind: 'unknown', why: 'paused' }))(conflictStill, [])).be.false();
    should(await stillTrueOf(answering(dirty()))(conflictStill, fleet('running'))).be.false();
    should(await stillTrueOf(() => undefined)(conflictStill, [])).be.false();
  });
});

describe('typing a builder to merge the base: only a notice the Mailbox types NOW is told', () => {
  type Sent = Awaited<ReturnType<Parameters<typeof builderSender>[0]['send']>>;
  type Cancelled = Awaited<ReturnType<Parameters<typeof builderSender>[0]['cancelSend']>>;
  const accepted = (disposition: string, sendId?: string): Sent =>
    ({ ok: true, value: { ferret: 'worker', disposition, ...(sendId === undefined ? {} : { sendId }) } }) as never;
  const cancelled = (cancelEffect: string | undefined): Cancelled =>
    ({ ok: true, value: { fate: 'cancelled', ...(cancelEffect === undefined ? {} : { cancelEffect }) } }) as never;
  const sender = (
    send: () => Promise<Sent>,
    cancelSend: (ferret: string, sendId: string) => Promise<Cancelled> = async () => cancelled('cleared'),
    held: string | undefined = undefined,
  ) => {
    const cancels: string[] = [];
    const port = builderSender(
      {
        send: async () => await send(),
        cancelSend: async (ferret, sendId) => {
          cancels.push(`${ferret}/${sendId}`);
          return await cancelSend(ferret, sendId);
        },
      },
      async () => held,
    );
    return { port, cancels };
  };

  it('should say sent for a notice typed now (or stored passively), and cancel nothing', async () => {
    for (const disposition of ['sent', 'delivered']) {
      const { port, cancels } = sender(async () => accepted(disposition, 's1'));
      should(await port('worker', 'merge', 's1')).equal('sent');
      should(cancels).eql([]);
    }
  });

  it('should send nothing while a person holds the ferret, and say a refusal or a throw is refused', async () => {
    let sends = 0;
    const held = sender(
      async () => {
        sends += 1;
        return accepted('sent');
      },
      undefined,
      'a person holds it',
    );
    should(await held.port('worker', 'merge', 's1')).equal('held');
    should(sends).equal(0);
    should(
      await sender(async () => ({ ok: false, error: { code: 'x', message: 'no' } }) as never).port('w', 'm', 's'),
    ).equal('refused');
    should(await sender(async () => Promise.reject(new Error('down'))).port('w', 'm', 's')).equal('refused');
  });

  it('should take back a notice the Mailbox keeps waiting, so it is never typed later when it may be stale', async () => {
    for (const disposition of ['queued', 'queued-for-revive', 'revived']) {
      for (const effect of ['cleared', 'not_in_pane']) {
        const { port, cancels } = sender(
          async () => accepted(disposition, 'minted'),
          async () => cancelled(effect),
        );
        should(await port('worker', 'merge', 's1')).equal('held');
        should(cancels).eql(['worker/minted']);
      }
    }
    const unnamed = sender(async () => accepted('queued'));
    await unnamed.port('worker', 'merge', 's1');
    should(unnamed.cancels).eql(['worker/s1']);
  });

  it('should say unsure when a waiting notice cannot be taken back or was left where it may still be typed', async () => {
    for (const effect of ['left_in_queue', 'left_in_composer', undefined])
      should(
        await sender(
          async () => accepted('queued', 's1'),
          async () => cancelled(effect),
        ).port('w', 'm', 's1'),
      ).equal('unsure');
    should(
      await sender(
        async () => accepted('queued', 's1'),
        async () => ({ ok: false, error: { code: 'x', message: 'n' } }) as never,
      ).port('w', 'm', 's1'),
    ).equal('unsure');
    should(
      await sender(
        async () => accepted('queued', 's1'),
        () => Promise.reject(new Error('down')),
      ).port('w', 'm', 's1'),
    ).equal('unsure');
  });
});
