import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { MailboxParts } from '../../../daemon/mailbox-api.ts';
import { pendingFor, stillToType } from '../../../daemon/lib/wake-pending.ts';
import { wakeDelivery } from '../../../daemon/lib/wake.ts';

/** Whether anything is still to be typed to a ferret: the answer the over-without-done judge asks Mailbox for. */

const FERRET = 'session-1' as FerretId;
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

describe('is anything still to be typed to this ferret', () => {
  it('should say none when the queue is empty and every send is settled', async () => {
    should(await pendingFor(parts([], [{ fate: 'delivered' }, { fate: 'timed_out' }]), FERRET)).equal('none');
    should(await pendingFor(parts([], []), FERRET)).equal('none');
  });

  it('should say some for a queued message, an accepted or queued send, a held one, or one typed and not sent', async () => {
    should(await pendingFor(parts([{ id: 'q1' }], []), FERRET)).equal('some');
    should(await pendingFor(parts([], [{ fate: 'accepted' }]), FERRET)).equal('some');
    should(await pendingFor(parts([], [{ fate: 'queued' }]), FERRET)).equal('some');
    should(await pendingFor(parts([], [{ fate: 'delivered', held: true }]), FERRET)).equal('some');
    should(await pendingFor(parts([], [{ fate: 'delivered', typedNotSent: true }]), FERRET)).equal('some');
  });

  it('should say unknown when the queue or the ledger cannot be read, or the id is not one', async () => {
    should(await pendingFor(parts([], new Error('ledger down')), FERRET)).equal('unknown');
    should(await pendingFor(parts([], []), '' as FerretId)).equal('unknown');
  });

  it('should be what the wake delivery offers beside `wake`', async () => {
    const delivery = wakeDelivery(parts([{ id: 'q1' }], []));
    should(await delivery.pendingFor?.(FERRET)).equal('some');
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
});
