import { describe, it } from 'bun:test';
import should from 'should';
import type { BoardApi, PrLink, TaskPage, TaskView } from '@ferretry/plugin-board/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import {
  builderSender,
  ciRunsOf,
  episodeSends,
  episodeTold,
  MAX_BUILDER_ATTEMPTS,
  openPulls,
  stillTrueOf,
} from '../../daemon/ci-waits.ts';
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

/**
 * A model of the real Mailbox's send states for ONE ferret, written from its own contract (`send-half.ts`, `delivery/service.ts`,
 * `queue/service.ts`): a message that waits is a queue entry with NO send-ledger row; the queue's cancel takes back only an entry
 * still waiting; the send cancel refuses a send the ledger has no row for; a cancelled id stays taken (a repeat of it is answered
 * as that old send: `delivered`, fate `cancelled`) and nothing is ever typed under it again; `release()` is the deliverer typing
 * whatever still waits when a hold lifts.
 */
function mailbox(behaviour: 'types' | 'waits' | 'handed-over' | 'unconfirmed' | 'throws' | 'refuses' = 'types') {
  const entries = new Map<string, { state: string; text: string }>();
  const rows = new Map<string, { fate: string; typed: boolean; text: string }>();
  const typed: string[] = [];
  const asked: string[] = [];
  const send = async (_ferret: string, _caller: unknown, request: { sendId?: string; message: string }) => {
    const sendId = request.sendId ?? 'unnamed';
    asked.push(sendId);
    const old = rows.get(sendId);
    if (old !== undefined)
      return { ok: true, value: { ferret: 'worker', disposition: 'delivered', sendId, fate: old.fate } };
    if (entries.has(sendId))
      return { ok: true, value: { ferret: 'worker', disposition: 'queued', sendId, fate: 'accepted' } };
    if (behaviour === 'throws') throw new Error('port down');
    if (behaviour === 'refuses') return { ok: false, error: { code: 'send_refused', message: 'no' } };
    if (behaviour === 'types') {
      typed.push(request.message);
      rows.set(sendId, { fate: 'accepted', typed: true, text: request.message });
      return { ok: true, value: { ferret: 'worker', disposition: 'sent', sendId, fate: 'accepted' } };
    }
    if (behaviour === 'unconfirmed') {
      typed.push(request.message);
      rows.set(sendId, { fate: 'unaccounted', typed: true, text: request.message });
      return { ok: false, error: { code: 'send_unconfirmed', message: `not proven (send ${sendId})` } };
    }
    if (behaviour === 'handed-over') {
      // The deliverer marked it typing and the send path kept an untyped row for a hold on the screen: nothing typed yet.
      entries.set(sendId, { state: 'typing', text: request.message });
      rows.set(sendId, { fate: 'accepted', typed: false, text: request.message });
      return {
        ok: true,
        value: { ferret: 'worker', disposition: 'queued', sendId, fate: 'accepted', waitReason: 'typing' },
      };
    }
    entries.set(sendId, { state: 'queued', text: request.message });
    return {
      ok: true,
      value: { ferret: 'worker', disposition: 'queued', sendId, fate: 'accepted', waitReason: 'typing' },
    };
  };
  const api = {
    send,
    queue: async () => ({ messages: [...entries].map(([id, entry]) => ({ id, state: entry.state })) }),
    sendRecord: async (_ferret: string, sendId: string) => {
      const row = rows.get(sendId);
      return row === undefined ? undefined : { sendId, fate: row.fate };
    },
    cancelQueued: async (_ferret: string, sendId: string) => {
      const entry = entries.get(sendId);
      if (entry === undefined) return { ok: false, error: { code: 'not_found', message: 'no such message' } };
      if (entry.state !== 'queued') return { ok: false, error: { code: 'not_waiting', message: entry.state } };
      entries.set(sendId, { ...entry, state: 'cancelled' });
      return { ok: true, value: { id: sendId, state: 'cancelled' } };
    },
    cancelSend: async (_ferret: string, sendId: string) => {
      const row = rows.get(sendId);
      if (row === undefined) return { ok: false, error: { code: 'send_refused', message: `has no send ${sendId}` } };
      if (row.fate === 'delivered' || row.typed)
        return { ok: false, error: { code: 'send_refused', message: 'already typed' } };
      rows.set(sendId, { ...row, fate: 'cancelled' });
      return { ok: true, value: { fate: 'cancelled', cancelEffect: 'not_in_pane' } };
    },
  };
  return {
    api: api as never as Parameters<typeof builderSender>[0],
    raw: api,
    typed,
    asked,
    /** The hold lifts: the deliverer types whatever still waits, the tracker whatever a row kept untyped. */
    release: () => {
      for (const [id, entry] of entries) {
        const row = rows.get(id);
        const kept = entry.state === 'typing' && row !== undefined && row.fate === 'accepted' && !row.typed;
        if (entry.state !== 'queued' && !kept) continue;
        typed.push(entry.text);
        entries.set(id, { ...entry, state: 'delivered' });
      }
    },
  };
}

describe('typing a builder to merge the base: only a notice that is still true when it is typed', () => {
  const sender = (m: ReturnType<typeof mailbox>, held: string | undefined = undefined) =>
    builderSender(m.api, async () => held);

  it('should say sent for a notice typed now, take nothing back, and ask under an id of the episode', async () => {
    const m = mailbox('types');
    should(await sender(m)('worker', 'merge main', 'ep')).equal('sent');
    should(m.typed).eql(['merge main']);
    should(m.asked).eql(['ep-1']);
  });

  it('should send nothing while a person holds the ferret', async () => {
    const m = mailbox('types');
    should(await sender(m, 'a person holds it')('worker', 'merge', 'ep')).equal('held');
    should(m.asked).eql([]);
  });

  it('should be refused only by an answer that says nothing was typed, and unsure by one that may have been', async () => {
    should(await sender(mailbox('refuses'))('w', 'm', 'ep')).equal('refused');
    // The port threw somewhere inside the send: nothing says no key went.
    should(await sender(mailbox('throws'))('w', 'm', 'ep')).equal('unsure');
  });

  it('should keep a send_unconfirmed notice as one that may have landed, and send nothing more for the episode', async () => {
    // A real Mailbox answers `send_unconfirmed` AFTER typing: it is no refusal, and the builder's copy may still land.
    const m = mailbox('unconfirmed');
    const port = sender(m);
    should(await port('worker', 'merge main', 'ep')).equal('unsure');
    should(m.typed).eql(['merge main']);
    should(m.asked).eql(['ep-1']);
  });

  it('should treat a send that came back unaccounted or timed out as one that may have landed', async () => {
    for (const fate of ['unaccounted', 'timed_out']) {
      const port = builderSender(
        {
          queue: async () => ({ messages: [] }),
          sendRecord: async () => undefined,
          send: async () => ({ ok: true, value: { ferret: 'worker', disposition: 'delivered', sendId: 'x', fate } }),
        } as never,
        async () => undefined,
      );
      should(await port('worker', 'merge', 'ep')).equal('unsure');
    }
  });

  it('should take back a notice a hold that came after the check left WAITING in the queue, so releasing the hold types nothing', async () => {
    // The queue holds it with no ledger row: the send cancel refuses (no such send), the queue's cancel is the take-back.
    const m = mailbox('waits');

    const answer = await sender(m)('worker', 'merge main', 'ep');
    m.release();

    should(answer).equal('held');
    should(m.typed).eql([]);
  });

  it('should take back a notice already handed over and kept untyped by the send path, so the tracker types nothing', async () => {
    const m = mailbox('handed-over');

    const answer = await sender(m)('worker', 'merge main', 'ep');
    m.release();

    should(answer).equal('held');
    should(m.typed).eql([]);
  });

  it('should ask a taken-back episode again under a NEW id, which the Mailbox types (a cancelled id is never typed again)', async () => {
    // First look: the hold is on the screen; second look: it is gone and the same episode is still true.
    const m = mailbox('waits');
    const port = sender(m);
    should(await port('worker', 'merge main', 'ep')).equal('held');
    const typing = mailbox('types');
    const both = {
      ...typing.raw,
      // The ferret's one Mailbox: what the first look kept (a cancelled queue entry) is still there for the second.
      queue: m.raw.queue,
      sendRecord: async (f: string, id: string) =>
        (await m.raw.sendRecord(f, id)) ?? (await typing.raw.sendRecord(f, id)),
    };

    const again = await builderSender(both as never, async () => undefined)('worker', 'merge main', 'ep');

    should(again).equal('sent');
    should(m.asked).eql(['ep-1']);
    should(typing.asked).eql(['ep-2']);
  });

  it('should never call an echo of a taken-back send sent (the Mailbox answers one as delivered with fate cancelled)', async () => {
    const port = builderSender(
      {
        queue: async () => ({ messages: [] }),
        sendRecord: async () => undefined,
        send: async () => ({
          ok: true,
          value: { ferret: 'worker', disposition: 'delivered', sendId: 'x', fate: 'cancelled' },
        }),
      } as never,
      async () => undefined,
    );
    should(await port('worker', 'merge', 'ep')).equal('refused');
  });

  it('should say unsure when a waiting notice cannot be taken back: already typed, left in the harness queue, or the answers fail', async () => {
    const move = (cancelSend: () => Promise<unknown>, cancelQueued: () => Promise<unknown>) =>
      builderSender(
        {
          queue: async () => ({ messages: [] }),
          sendRecord: async () => undefined,
          send: async () => ({
            ok: true,
            value: { ferret: 'worker', disposition: 'queued', sendId: 'x', fate: 'queued' },
          }),
          cancelSend,
          cancelQueued,
        } as never,
        async () => undefined,
      );
    const refused = async () => ({ ok: false, error: { code: 'not_waiting', message: 'delivered' } });
    const left = (cancelEffect: string | undefined) => async () => ({
      ok: true,
      value: { fate: 'cancelled', ...(cancelEffect === undefined ? {} : { cancelEffect }) },
    });
    for (const effect of ['left_in_queue', 'left_in_composer', 'stuck', undefined])
      should(await move(left(effect), refused)('w', 'm', 'ep')).equal('unsure');
    should(await move(async () => ({ ok: false, error: { code: 'x', message: 'n' } }), refused)('w', 'm', 'ep')).equal(
      'unsure',
    );
    should(
      await move(
        () => Promise.reject(new Error('down')),
        () => Promise.reject(new Error('down')),
      )('w', 'm', 'ep'),
    ).equal('unsure');
  });

  it('should be held, sending nothing, once the Mailbox has seen every attempt of the episode (a cap on records, not a guess)', async () => {
    const m = mailbox('types');
    const full = {
      ...m.api,
      queue: async () => ({
        messages: Array.from({ length: MAX_BUILDER_ATTEMPTS }, (_, n) => ({ id: `ep-${n + 1}`, state: 'cancelled' })),
      }),
    };
    should(await builderSender(full as never, async () => undefined)('worker', 'merge', 'ep')).equal('held');
    should(m.asked).eql([]);
  });

  it('should refuse, sending nothing, when the Mailbox cannot say which attempts it has seen', async () => {
    const m = mailbox('types');
    const blind = { ...m.api, queue: () => Promise.reject(new Error('down')) };
    should(await builderSender(blind as never, async () => undefined)('worker', 'merge', 'ep')).equal('refused');
    should(m.asked).eql([]);
  });

  it('should take back the ledger row a refused hand-over kept beside a waiting notice, and say unsure when that row cannot be cleared', async () => {
    const beside = (cancelEffect: string) => {
      let reads = 0;
      return builderSender(
        {
          queue: async () => ({ messages: [] }),
          // Fresh when the id is chosen; a row appears by the time the queue entry is cancelled.
          sendRecord: async () => (reads++ === 0 ? undefined : { sendId: 'ep-1', fate: 'accepted' }),
          send: async () => ({
            ok: true,
            value: { ferret: 'worker', disposition: 'queued', sendId: 'ep-1', fate: 'accepted' },
          }),
          cancelQueued: async () => ({ ok: true, value: { id: 'ep-1', state: 'cancelled' } }),
          cancelSend: async () => ({ ok: true, value: { fate: 'cancelled', cancelEffect } }),
        } as never,
        async () => undefined,
      );
    };
    should(await beside('cleared')('worker', 'm', 'ep')).equal('held');
    should(await beside('left_in_composer')('worker', 'm', 'ep')).equal('unsure');
  });

  it('should say unsure when it cannot read whether a row sits beside the notice it took back and the row cannot be cleared', async () => {
    let reads = 0;
    const port = builderSender(
      {
        queue: async () => ({ messages: [] }),
        sendRecord: async () => (reads++ === 0 ? undefined : Promise.reject(new Error('down'))),
        send: async () => ({
          ok: true,
          value: { ferret: 'worker', disposition: 'queued', sendId: 'ep-1', fate: 'accepted' },
        }),
        cancelQueued: async () => ({ ok: true, value: { id: 'ep-1', state: 'cancelled' } }),
        cancelSend: async () => ({ ok: false, error: { code: 'send_refused', message: 'has no send' } }),
      } as never,
      async () => undefined,
    );
    should(await port('worker', 'm', 'ep')).equal('unsure');
  });
});

describe('an episode already typed to a builder is never typed again, whatever the Warden remembers (r10)', () => {
  const sender = (api: unknown) => builderSender(api as never, async () => undefined);

  it('should say unsure, typing nothing, when an earlier suffix of the episode was delivered (a told memory that was evicted)', async () => {
    const m = mailbox('types');
    const port = sender(m.api);
    should(await port('worker', 'merge main', 'ep')).equal('sent');

    // The told list lost the episode: the same episode is asked again.
    should(await port('worker', 'merge main', 'ep')).equal('unsure');
    should(m.typed).eql(['merge main']);
    should(m.asked).eql(['ep-1']);
  });

  it('should find a delivered attempt behind taken-back ones: ep-1 taken back, ep-2 typed, ep-3 never asked', async () => {
    const waits = mailbox('waits');
    const typing = mailbox('types');
    const both = {
      ...typing.raw,
      queue: waits.raw.queue,
      sendRecord: async (f: string, id: string) =>
        (await waits.raw.sendRecord(f, id)) ?? (await typing.raw.sendRecord(f, id)),
    };
    should(await sender(waits.api)('worker', 'merge', 'ep')).equal('held');
    should(await sender(both)('worker', 'merge', 'ep')).equal('sent');

    should(await sender(both)('worker', 'merge', 'ep')).equal('unsure');
    should(typing.asked).eql(['ep-2']);
  });

  it('should count a waiting or untaken queue entry as told, and a taken-back one as not', async () => {
    const waiting = {
      queue: async () => ({ messages: [{ id: 'ep-1', state: 'queued' }] }),
      sendRecord: async () => undefined,
    };
    should(await sender({ ...waiting, send: async () => Promise.reject(new Error('no')) })('worker', 'm', 'ep')).equal(
      'unsure',
    );
    should((await episodeSends(waiting as never, 'worker' as never, 'ep')).kind).equal('told');
    const taken = {
      queue: async () => ({ messages: [{ id: 'ep-1', state: 'cancelled' }] }),
      sendRecord: async () => undefined,
    };
    should(await episodeSends(taken as never, 'worker' as never, 'ep')).eql({ kind: 'fresh', id: 'ep-2' });
  });

  it('should count a ledger row that was not taken back, or one that cannot be read, as told', async () => {
    const row = (fate: string) => ({
      queue: async () => ({ messages: [] }),
      sendRecord: async () => ({ sendId: 'ep-1', fate }),
    });
    for (const fate of ['accepted', 'delivered', 'unaccounted'])
      should((await episodeSends(row(fate) as never, 'worker' as never, 'ep')).kind).equal('told');
    should(await episodeSends(row('cancelled') as never, 'worker' as never, 'ep')).eql({ kind: 'exhausted' });
    const unreadable = { queue: async () => ({ messages: [] }), sendRecord: () => Promise.reject(new Error('down')) };
    should((await episodeSends(unreadable as never, 'worker' as never, 'ep')).kind).equal('told');
  });

  it('should answer episodeTold from the same read: told or unreadable is yes, fresh or exhausted is no', async () => {
    const m = mailbox('types');
    should(await episodeTold(m.api)('worker', 'ep')).be.false();
    await sender(m.api)('worker', 'merge', 'ep');
    should(await episodeTold(m.api)('worker', 'ep')).be.true();
    const blind = { queue: () => Promise.reject(new Error('down')), sendRecord: async () => undefined };
    should(await episodeTold(blind as never)('worker', 'ep')).be.true();
    const spent = {
      queue: async () => ({
        messages: Array.from({ length: MAX_BUILDER_ATTEMPTS }, (_, n) => ({ id: `ep-${n + 1}`, state: 'cancelled' })),
      }),
      sendRecord: async () => ({ sendId: 'x', fate: 'cancelled' }),
    };
    should(await episodeTold(spent as never)('worker', 'ep')).be.false();
  });
});
