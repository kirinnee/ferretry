import type { ChainAsk } from '../recovery.ts';

/**
 * WHAT AUTHORISES A PROVIDER PRESS (W1-4): recovery presses a site's provider button, or a provider's account chooser, by
 * itself ONLY under an approval the owner gave for exactly this: bound to the LIVE browser profile (`ask.identity`) and to
 * the exact relying-site -> provider chain (`ask.site`, `ask.provider`), for this ferret, in force. Anything looser is not
 * authority:
 *
 * - a standing rule or plan line for the provider's OWN password sign-in covers typing that password where it was pinned,
 *   not a fresh session at some relying site, and it names no profile;
 * - a provider session that happens to be live is a fact about the browser, not a decision by the owner.
 *
 * W1-8's chain grant is the source that proves that scope, and it is not built yet. Until it is attached, NOTHING covers
 * anything: every provider chain hands the page to the owner (`because: 'authority'`). That is deliberate: the owner is
 * asked instead of a grant being guessed at from approvals that were given for something else.
 */
export interface ChainGrants {
  /** An in-force approval bound to this ferret, this profile and exactly this site -> provider chain. */
  inForce(ask: ChainAsk): Promise<boolean>;
}

export class ChainAuthority {
  #grants: ChainGrants | undefined;

  /** W1-8: the one source that can prove a chain's scope. */
  attach(grants: ChainGrants): void {
    this.#grants = grants;
  }

  async covers(ask: ChainAsk): Promise<boolean> {
    return (await this.#grants?.inForce(ask).catch(() => false)) === true;
  }
}
