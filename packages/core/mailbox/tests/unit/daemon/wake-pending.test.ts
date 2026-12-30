import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { MailboxParts } from '../../../daemon/mailbox-api.ts';
import { pendingFor, stillToType } from '../../../daemon/lib/wake-pending.ts';
import { passiveReceipt } from '../../../daemon/lib/passive-lead.ts';
import { wakeDelivery } from '../../../daemon/lib/wake.ts';

/** Whether anything is still to be typed to a ferret: the answer the over-without-done judge asks Mailbox for. */

const FERRET = 'session-1' as FerretId;
/** A ledger row as the answer reads it: delivered at 23:00:02 unless a field says otherwise. */
const row = (change: Record<string, unknown> = {}) => ({
  sendId: 'send-1',
  fate: 'delivered',
  acceptedAt: '2026-12-24T22:59:00.000Z',
  attemptAt: '2026-12-24T23:00:02.000Z',
  ...change,
});
const parts =
  (queued: readonly unknown[], sends: readonly unknown[] | Error): (() => MailboxParts) =>
  () =>
    ({
      queue: { list: async () => queued },
      ledger: {
        list: async () => {
          if (sends instanceof Error) throw sends;
          return sends;
        },
      },
    }) as unknown as MailboxParts;

/** The answer without its word about the owner, which has rows of its own. */
const ofAny = async (...asked: Parameters<typeof pendingFor>) => {
  const { owner: _owner, ...any } = await pendingFor(...asked);
  return any;
};

describe('what the owner wrote to this ferret', () => {
  const AT = '2026-12-24T22:59:00.000Z';
  const queued = (change: Record<string, unknown>) => ({ id: 'q1', state: 'queued', enqueuedAt: AT, ...change });

  it('should say when the owner last wrote, typed to it or handed on by a part of Ferretry in their name', async () => {
    for (const change of [{}, { senderKind: 'human' }, { by: { kind: 'owner', feature: 'Agenda' } }])
      should((await pendingFor(parts([], [row({ ...change, attemptAt: AT })]), FERRET)).owner).eql({
        waits: false,
        lastAt: AT,
      });
    should((await pendingFor(parts([queued({ sender: 'human', state: 'read' })], []), FERRET)).owner).eql({
      waits: false,
      lastAt: AT,
    });
  });

  it('should count one that waited in the queue from the moment it was typed', async () => {
    const typed = { acceptedAt: '2026-12-24T23:00:00.000Z', attemptAt: '2026-12-24T23:00:07.000Z' };
    for (const fate of ['delivered', 'unaccounted'])
      should((await pendingFor(parts([], [row({ ...typed, fate })]), FERRET)).owner).eql({
        waits: false,
        lastAt: typed.attemptAt,
      });
    // An attempt that typed nothing for good is no moment it reached the ferret.
    should((await pendingFor(parts([], [row({ ...typed, fate: 'timed_out' })]), FERRET)).owner?.lastAt).equal(
      typed.acceptedAt,
    );
  });

  it('should say that one of theirs waits, in the queue or typed and not sent', async () => {
    should((await pendingFor(parts([queued({ sender: 'human' })], []), FERRET)).owner?.waits).be.true();
    should((await pendingFor(parts([], [row({ fate: 'accepted' })]), FERRET)).owner?.waits).be.true();
    should((await pendingFor(parts([], [row({ typedNotSent: true })]), FERRET)).owner?.waits).be.true();
  });

  it('should never take a ferret’s message, or one Ferretry wrote itself, for theirs', async () => {
    for (const change of [
      { from: 'session-2', senderKind: 'agent' },
      { senderKind: 'daemon' },
      { senderKind: 'daemon', by: { kind: 'ferretry', feature: 'Warden' } },
    ])
      should((await pendingFor(parts([], [row({ ...change, fate: 'accepted' })]), FERRET)).owner).eql({ waits: false });
    should((await pendingFor(parts([queued({ sender: 'agent', from: 'session-2' })], []), FERRET)).owner).eql({
      waits: false,
    });
  });

  it('should say nothing of the owner when the queue or the ledger cannot be read', async () => {
    should((await pendingFor(parts([], new Error('ledger down')), FERRET)).owner).be.undefined();
  });
});

describe('is anything still to be typed to this ferret', () => {
  it('should say none when the queue is empty and every send is settled', async () => {
    should(await ofAny(parts([], [row({ fate: 'cancelled' }), row({ fate: 'withdrawn' })]), FERRET)).eql({
      pending: 'none',
    });
    should(await ofAny(parts([], []), FERRET)).eql({ pending: 'none' });
  });

  it('should say some for a queued message, an accepted or queued send, a held one, or one typed and not sent', async () => {
    should((await pendingFor(parts([{ id: 'q1', state: 'queued' }], []), FERRET)).pending).equal('some');
    should((await pendingFor(parts([], [row({ fate: 'accepted' })]), FERRET)).pending).equal('some');
    should((await pendingFor(parts([], [row({ fate: 'queued' })]), FERRET)).pending).equal('some');
    should((await pendingFor(parts([], [row({ fate: 'delivered', held: true })]), FERRET)).pending).equal('some');
    should((await pendingFor(parts([], [row({ fate: 'delivered', typedNotSent: true })]), FERRET)).pending).equal(
      'some',
    );
  });

  it('should not count what the queue only remembers: its list keeps every delivered and read message for good', async () => {
    const asked = async (state: string) =>
      (
        await pendingFor(
          parts(
            [
              { id: 'q1', state: 'read' },
              { id: 'q2', state },
            ],
            [row({ sendId: 'q2' })],
          ),
          FERRET,
        )
      ).pending;
    for (const state of ['delivered', 'read', 'cancelled', 'failed', 'unconfirmed'])
      should(await asked(state)).equal('none');
    for (const state of ['queued', 'typing']) should(await asked(state)).equal('some');
  });

  it('should say unknown, and name no instant, when the queue or the ledger cannot be read, or the id is not one', async () => {
    should(await ofAny(parts([], new Error('ledger down')), FERRET)).eql({ pending: 'unknown' });
    should(await ofAny(parts([], []), '' as FerretId)).eql({ pending: 'unknown' });
  });

  it('should name when the newest message was TYPED (its attempt), not when it was proved, and never the judge’s own question', async () => {
    const sends = [
      row({ sendId: 's1', attemptAt: '2026-12-24T23:00:01.000Z', fateAt: '2026-12-24T23:00:09.000Z' }),
      row({ sendId: 's2', attemptAt: '2026-12-24T23:00:03.000Z', fateAt: '2026-12-24T23:00:04.000Z' }),
      row({ sendId: 'over:session-1:1:x', attemptAt: '2026-12-24T23:00:20.000Z' }),
    ];
    should(await ofAny(parts([], sends), FERRET)).eql({
      pending: 'none',
      lastHandedAt: '2026-12-24T23:00:03.000Z',
      lastWorkAt: '2026-12-24T23:00:03.000Z',
    });
  });

  it('should leave the Warden’s messages out of the new work, count a monitor’s wake as work, and count one whose sender is not named', async () => {
    const sends = [
      row({ sendId: 'lead', attemptAt: '2026-12-24T23:00:01.000Z', by: { kind: 'ferret', name: 'lead' } }),
      row({ sendId: 'warden', attemptAt: '2026-12-24T23:00:05.000Z', by: { kind: 'ferretry', feature: 'Warden' } }),
      row({ sendId: 'wake:s:1', attemptAt: '2026-12-24T23:00:07.000Z' }),
      row({ sendId: 'monitor', attemptAt: '2026-12-24T23:00:08.000Z', by: { kind: 'ferretry', feature: 'Monitor' } }),
    ];
    should(await ofAny(parts([], sends), FERRET)).eql({
      pending: 'none',
      lastHandedAt: '2026-12-24T23:00:08.000Z',
      lastWorkAt: '2026-12-24T23:00:08.000Z',
    });
    // Only the Warden's and the judge's own are no work: leave the monitor's and its wake out and the lead's stands alone.
    should(
      (
        await pendingFor(
          parts(
            [],
            sends.filter(send => send.sendId === 'lead' || send.sendId === 'warden'),
          ),
          FERRET,
        )
      ).lastWorkAt,
    ).equal('2026-12-24T23:00:01.000Z');
    // The agenda is Ferretry too, but it is not named as one that is no work: it counts.
    should(
      (
        await pendingFor(
          parts([], [row({ attemptAt: '2026-12-24T23:00:02.000Z', by: { kind: 'ferretry', feature: 'Agenda' } })]),
          FERRET,
        )
      ).lastWorkAt,
    ).equal('2026-12-24T23:00:02.000Z');
    // A row that was never typed (cancelled) names nothing; one with no attempt falls back to its proof, then its acceptance.
    should(await ofAny(parts([], [row({ fate: 'cancelled', attemptAt: '2026-12-24T23:00:02.000Z' })]), FERRET)).eql({
      pending: 'none',
    });
    should(
      (await pendingFor(parts([], [row({ attemptAt: undefined, fateAt: '2026-12-24T23:00:06.000Z' })]), FERRET))
        .lastHandedAt,
    ).equal('2026-12-24T23:00:06.000Z');
    should(
      (await pendingFor(parts([], [row({ attemptAt: undefined, fateAt: undefined })]), FERRET)).lastHandedAt,
    ).equal('2026-12-24T22:59:00.000Z');
    should((await pendingFor(parts([], [row({ attemptAt: 'not a time' })]), FERRET)).lastHandedAt).equal(undefined);
  });

  it('should count a passive notice as typed never: it is stored as delivered and no turn began for it', async () => {
    const notice = passiveReceipt('notice-1', 'a helper ended', '2026-12-24T23:00:30.000Z');
    should(await ofAny(parts([], [row(), notice]), FERRET)).eql({
      pending: 'none',
      lastHandedAt: '2026-12-24T23:00:02.000Z',
      lastWorkAt: '2026-12-24T23:00:02.000Z',
    });
    should(await ofAny(parts([], [notice]), FERRET)).eql({ pending: 'none' });
  });

  it('should count a send that timed out in the queue as typed never: it was proven absent', async () => {
    const lost = row({ sendId: 'lost', fate: 'timed_out', attemptAt: undefined, fateAt: '2026-12-24T23:00:40.000Z' });
    should(await ofAny(parts([], [lost]), FERRET)).eql({ pending: 'none' });
    should(await ofAny(parts([], [row(), lost]), FERRET)).eql({
      pending: 'none',
      lastHandedAt: '2026-12-24T23:00:02.000Z',
      lastWorkAt: '2026-12-24T23:00:02.000Z',
    });
  });

  it('should count a send typed and not proved yet (unaccounted) as typed, at its attempt', async () => {
    should(await ofAny(parts([], [row({ fate: 'unaccounted', attemptAt: '2026-12-24T23:00:05.000Z' })]), FERRET)).eql({
      pending: 'none',
      lastHandedAt: '2026-12-24T23:00:05.000Z',
      lastWorkAt: '2026-12-24T23:00:05.000Z',
    });
  });

  it('should be what the wake delivery offers beside `wake`', async () => {
    const delivery = wakeDelivery(parts([{ id: 'q1', state: 'queued' }], []));
    should((await delivery.pendingFor?.(FERRET))?.pending).equal('some');
  });

  it('should count a send as still to type by its fate and flags alone', () => {
    should(stillToType({ fate: 'delivered' } as never)).equal(false);
    should(stillToType({ fate: 'accepted' } as never)).equal(true);
  });

  it('should carry the instant a wake was delivered, from its queue message or its ledger row, and none when neither says', async () => {
    const KEY = 'over:session-1:1:2026-12-24T23:00:00.000Z';
    const send = {
      keptSend: async () => ({ ferret: 'session-1', disposition: 'sent', sendId: KEY, fate: 'accepted' }),
    };
    const make = (queued: readonly unknown[], sends: readonly unknown[]) =>
      wakeDelivery(
        () =>
          ({
            send,
            queue: { list: async () => queued },
            ledger: { list: async () => sends },
          }) as unknown as MailboxParts,
      );
    const ask = async (delivery: ReturnType<typeof wakeDelivery>) =>
      await delivery.wake(FERRET, { key: KEY, text: 'x' });
    should(await ask(make([{ id: KEY, state: 'delivered', stateAt: '2026-12-24T23:00:03.400Z' }], []))).eql({
      kind: 'accepted',
      sendId: KEY,
      state: 'delivered',
      at: '2026-12-24T23:00:03.400Z',
    });
    // The row says when it was TYPED (attemptAt), not when the transcript proved it later (fateAt).
    should(
      await ask(
        make(
          [],
          [
            {
              sendId: KEY,
              fate: 'delivered',
              attemptAt: '2026-12-24T23:00:03.600Z',
              fateAt: '2026-12-24T23:00:09.000Z',
            },
          ],
        ),
      ),
    ).eql({
      kind: 'accepted',
      sendId: KEY,
      state: 'delivered',
      at: '2026-12-24T23:00:03.600Z',
    });
    should(await ask(make([], [{ sendId: KEY, fate: 'accepted' }]))).eql({
      kind: 'accepted',
      sendId: KEY,
      state: 'delivered',
    });
  });

  it('should name the instant it was TYPED, not the later one at which the queue called it delivered: a quick answer ends between them', async () => {
    const KEY = 'over:session-1:1:2026-12-24T23:00:00.000Z';
    const queued = [{ id: KEY, state: 'delivered', stateAt: '2026-12-24T23:00:03.584Z' }];
    const instant = async (sent: Record<string, unknown>) => {
      const parts = {
        send: { keptSend: async () => ({ ferret: 'session-1', disposition: 'sent', sendId: KEY, fate: 'accepted' }) },
        queue: { list: async () => queued },
        ledger: { list: async () => [{ sendId: KEY, fate: 'accepted', ...sent }] },
      };
      const receipt = await wakeDelivery(() => parts as unknown as MailboxParts).wake(FERRET, { key: KEY, text: 'x' });
      return receipt.kind === 'accepted' ? receipt.at : receipt;
    };
    should(await instant({ attemptAt: '2026-12-24T23:00:03.267Z' })).equal('2026-12-24T23:00:03.267Z');
    // A row whose attempt typed nothing says nothing of when it was typed: the queue's instant stands.
    const never = { attemptAt: '2026-12-24T23:00:01.000Z' };
    should(await instant({ ...never, untyped: true })).equal('2026-12-24T23:00:03.584Z');
    should(await instant({ ...never, held: true })).equal('2026-12-24T23:00:03.584Z');
    should(await instant({})).equal('2026-12-24T23:00:03.584Z');
  });
});
