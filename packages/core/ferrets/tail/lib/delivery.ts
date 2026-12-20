/**
 * THE DAEMON'S SIDE OF A TAIL SEND (FT-A2c): the Tail host announces one attempt (`tails.deliver`) and this puts it on the
 * channel it names, through the {@link TailDelivery} the Mailbox registered, then tells the host what came of it
 * (`tails.delivered`). It listens on every link that is up and on none that is not.
 *
 * AT MOST ONCE per (ferretId, sendId, n, channel): the words go on the channel one time however often the host announces
 * the attempt (a host that restarted and was told again, a duplicate event). A repeat while it runs joins the run; a repeat
 * after it answered gets the FIRST answer again, never a second delivery. Memory is bounded: the oldest ANSWERED entries
 * are dropped first, and an attempt still running is never dropped.
 *
 * WHAT AN ANSWER IS (S-3): `refused` only when nothing could have left: there is no delivery registered on this daemon. A
 * delivery that throws is `unknown`, never `refused`: it may have typed before it failed.
 */
import type { BusPeer, BusRequestId } from '@ferretry/kernel/contract/bus';
import type { Cancel } from '@ferretry/kernel/contract';
import type { ProcessState } from '@ferretry/kernel/contract/bus';
import {
  type AttemptResult,
  type DeliverEventWire,
  type TailDelivery,
  DeliverEventSchema,
} from '../../contract/index.ts';
import type { TailsApi } from './api.ts';

/** How many attempts the daemon remembers answers for. Older answered ones are forgotten first. */
export const DELIVERY_MEMORY = 1_024;

export interface TailDeliveryListener {
  /** The delivery the Mailbox gives; the latest one stands until the returned function is called (and is still the latest). */
  register(delivery: TailDelivery): Cancel;
  /** The Tail host's state changed: listen while it is up, stop otherwise. `peer` is read only when up. */
  onState(state: ProcessState, peer: () => BusPeer<TailsApi>): void;
  stop(): void;
}

interface Entry {
  /** The first answer, once there is one. */
  answer?: AttemptResult;
  readonly run: Promise<AttemptResult>;
}

const keyOf = (event: DeliverEventWire): string =>
  JSON.stringify([event.ferretId, event.sendId, event.n, event.channel]);

export function createTailDeliveryListener(deps: { readonly newId: () => BusRequestId }): TailDeliveryListener {
  let current: TailDelivery | undefined;
  let hearing: Cancel | undefined;
  const entries = new Map<string, Entry>();

  const forget = (): void => {
    for (const [key, entry] of entries) {
      if (entries.size <= DELIVERY_MEMORY) return;
      if (entry.answer !== undefined) entries.delete(key);
    }
  };

  const run = async (event: DeliverEventWire): Promise<AttemptResult> => {
    const delivery = current;
    if (delivery === undefined) return { result: 'refused', reason: 'nothing on this daemon sends for the Tail host' };
    try {
      return await delivery.deliver({
        ferretId: event.ferretId,
        sendId: event.sendId,
        n: event.n,
        channel: event.channel,
        text: event.text,
      });
    } catch {
      return { result: 'unknown', reason: 'the daemon could not tell what the channel did' };
    }
  };

  const answerFor = (event: DeliverEventWire): Promise<AttemptResult> => {
    const key = keyOf(event);
    const held = entries.get(key);
    if (held !== undefined) return held.run;
    const entry: Entry = {
      run: run(event).then(answer => {
        entry.answer = answer;
        return answer;
      }),
    };
    entries.set(key, entry);
    forget();
    return entry.run;
  };

  const hear = (peer: BusPeer<TailsApi>, body: unknown): void => {
    const parsed = DeliverEventSchema.safeParse(body);
    if (!parsed.success) return;
    const event = parsed.data;
    // The answer is told once the delivery has settled; a host that is gone then simply does not hear it, and it waits as unknown.
    void answerFor(event).then(result =>
      peer.call(deps.newId(), 'tails.delivered', {
        ferretId: event.ferretId,
        sendId: event.sendId,
        n: event.n,
        channel: event.channel,
        result,
      }),
    );
  };

  const stop = (): void => {
    hearing?.();
    hearing = undefined;
  };

  return {
    register: delivery => {
      current = delivery;
      return () => {
        if (current === delivery) current = undefined;
      };
    },
    onState: (state, peer) => {
      stop();
      if (state !== 'up') return;
      const via = peer();
      hearing = via.onEvent('tails.deliver', body => hear(via, body));
    },
    stop,
  };
}
