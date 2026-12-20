import type { ChannelKind, FerretHarness } from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';

/** A slow or unavailable launch read keeps today's Mailbox path. This observation is never delivery evidence. */
export async function readDeliveryChannel(
  bound: Pick<FerretHarness, 'deliveryChannel'>,
  clock: Pick<Clock, 'after'>,
): Promise<ChannelKind | undefined> {
  if (bound.deliveryChannel === undefined) return undefined;
  return await new Promise(resolve => {
    let done = false;
    let cancel: (() => void) | undefined;
    const finish = (channel: ChannelKind | undefined): void => {
      if (done) return;
      done = true;
      cancel?.();
      resolve(channel);
    };
    try {
      cancel = clock.after(milliseconds(1_000), () => finish(undefined));
      if (done) {
        cancel();
        return;
      }
      void Promise.resolve()
        .then(() => bound.deliveryChannel!())
        .then(finish, () => finish(undefined));
    } catch {
      finish(undefined);
    }
  });
}
