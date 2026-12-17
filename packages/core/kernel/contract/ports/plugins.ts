/** One plugin this build carries, as any plugin may read it: what the signed plugin list (Plugin Host) is built from. */
export interface PluginInventoryEntry {
  readonly id: string;
  readonly version: string;
  /** A core piece: never replaced, never off. */
  readonly core: boolean;
  /** Serving now (not turned off, not failed). */
  readonly on: boolean;
  /** SHA-256 of the plugin's client half as this release compiled it; absent when it has no client half. */
  readonly clientHash?: string;
}

/**
 * The plugins compiled into this daemon, read-only and open to every plugin: ids, versions, whether each is on and the
 * hash of its client half. Nothing here is secret, and nothing here can change a plugin.
 */
export interface PluginsPort {
  inventory(): readonly PluginInventoryEntry[];
}
