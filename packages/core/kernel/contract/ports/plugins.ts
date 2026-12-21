/** What one package declares for a client half, and whose contracts it consumes: route and socket keys, event names, ids. */
export interface PluginClientBridges {
  readonly consumes: readonly string[];
  readonly routes: readonly string[];
  readonly sockets: readonly string[];
  readonly events: readonly string[];
}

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
  /** Absent when the build does not say what the package consumes, so a partial description is never given. */
  readonly bridges?: PluginClientBridges;
  /** Literal network hosts exactly as declared; resolver declarations do not name fixed hosts. */
  readonly networkHosts?: readonly string[];
}

/**
 * The plugins compiled into this daemon, read-only and open to every plugin: ids, versions, whether each is on, the
 * hash of its client half and what it declares for one. Nothing here is secret, and nothing here can change a plugin.
 */
export interface PluginsPort {
  inventory(): readonly PluginInventoryEntry[];
  /**
   * The first `/v1/` segment of every route the daemon serves under a fixed name (`pair`, `sessions`, `plugins`, …), read
   * from the one route table the dispatcher matches against: a plugin id equal to one of them would take the unmatched
   * remainder of that built-in path, so no added plugin may be given one.
   */
  claimedSegments(): readonly string[];
}
