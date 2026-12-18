import type { ChainAsk } from '../recovery.ts';
import type { SignInGrantSource } from './plans.ts';

/**
 * WHAT AUTHORISES A PROVIDER PRESS (W1-4): recovery may press a site's provider button or a provider's account chooser
 * by itself only when authority the owner ALREADY gave covers it, never because the provider's session happens to be live.
 * Today that is the approvals the Vault's fill path reads: a task-plan line or a standing rule, in force, for the chain's
 * own sign-in (the relying site's or the provider's), whose scope covers this ferret, through the same last check a fill
 * takes. W1-8's just-in-time grant joins here as one more source. With none, the owner decides.
 *
 * Built before the grants exist (Accounts' guide is told to Browsers early), so the source is attached once they are;
 * until then nothing covers anything.
 */
export class ChainAuthority {
  #grants: SignInGrantSource | undefined;
  #now: () => number = () => 0;

  attach(grants: SignInGrantSource, now: () => number): void {
    this.#grants = grants;
    this.#now = now;
  }

  async covers(ask: ChainAsk): Promise<boolean> {
    const grants = this.#grants;
    if (grants === undefined) return false;
    const project = await grants.projectOf(ask.ferret).catch(() => undefined);
    const at = { sessionId: ask.ferret, project, roles: [], now: this.#now() } as const;
    return grants
      .of(ask.ferret)
      .some(
        grant =>
          grant.surface === 'page' &&
          grant.state === 'in-force' &&
          (grant.signIn === ask.site || grant.signIn === ask.provider) &&
          grants.holds(grant, at),
      );
  }
}
