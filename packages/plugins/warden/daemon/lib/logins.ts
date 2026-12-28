import { type AccountInventoryPort, selectableAutoAccounts } from './foreign.ts';
import type { WardenAgentInventory } from './sweep.ts';

/**
 * The Warden's view of the fleet's logins, by NAME.
 *
 * A login is spelled the way an operator types it (`claude-default`): that is what `warden.yaml`
 * stores, what the picker offers, what a usage row is keyed by and what a start resolves. The fleet
 * manifest's opaque id is a different spelling of the same runtime, and offering it here made the
 * Warden's own check call a valid login unknown and its failover call it not installed.
 */
export class FleetWardenAgents implements WardenAgentInventory {
  constructor(
    private readonly inventory: AccountInventoryPort,
    readonly defaultRuntime: () => Promise<string | undefined>,
  ) {}

  /** The sign-in a runtime runs on, from the inventory's own row (`credential`); `undefined` when the inventory does not say. */
  async loginOf(runtime: string): Promise<string | undefined> {
    const credential = (await this.inventory.accounts()).find(account => account.agent === runtime)?.credential;
    return typeof credential === 'string' ? credential : undefined;
  }

  async installed(): Promise<readonly string[]> {
    return selectableAutoAccounts(await this.inventory.accounts()).map(account => account.agent);
  }

  /**
   * The name a stored reference means today: a runtime's own name, else the name it had before, else
   * its id — the order a start resolves in. `undefined` for a reference no runtime answers to, and
   * for an `ids.json` that cannot be read: a reference left alone is never worse than a wrong rewrite.
   */
  async currentName(reference: string): Promise<string | undefined> {
    const published = await this.inventory.accounts();
    const byName = published.find(account => account.agent === reference);
    if (byName !== undefined) return byName.agent;
    return published.find(account => account.id === reference)?.agent;
  }
}
