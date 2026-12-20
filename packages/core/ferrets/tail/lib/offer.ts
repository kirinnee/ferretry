/**
 * `tails.offer` (FT-24 part b): served only by a Tail host on a linked machine, where the program's context can say what
 * that machine offers. The daemon's own Tail host has none, so it answers the bus's `unknown-method`.
 */
import type { BusPayload, HostedProgramContext } from '@ferretry/kernel/contract/bus';
import type { TailsHostOfferApi } from '../../contract/tail/offer-wire.ts';
import type { TailHost } from './host.ts';

type Offer = TailsHostOfferApi['methods']['tails.offer']['response'];
type Served = Pick<TailHost, 'methods' | 'handlers'>;

export function withOffer(host: Served, offer: HostedProgramContext['offer']): Served {
  if (offer === undefined) return { methods: host.methods, handlers: host.handlers };
  return {
    methods: { ...host.methods, 'tails.offer': { effect: 'none' } },
    handlers: {
      ...host.handlers,
      'tails.offer': async () => {
        const value: Offer = await offer();
        return { ok: true, value: value as unknown as BusPayload };
      },
    },
  };
}
