import type { LinkHostOffer } from '@ferretry/kernel/contract';

/**
 * WHAT A LINKED HOST OFFERS (FT-24 part b), as the daemon asks for it: the folders its owner allowed there, by name, and the
 * harness logins it has, by name. No path and no credential crosses the link.
 *
 *   - method `tails.offer`  -> the offer, read fresh. Only a Tail host on a linked machine serves it.
 */
export interface TailsHostOfferApi {
  readonly methods: {
    readonly 'tails.offer': {
      readonly request: null;
      readonly response: LinkHostOffer;
      readonly effect: 'none';
    };
  };
}
