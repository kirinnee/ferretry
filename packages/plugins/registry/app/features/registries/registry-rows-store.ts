/**
 * THE ONE READ A LIST OF ROWS SHARES. Every skill (or MCP) row says where its item stands in registries, and that is the same
 * two lists for all of them: the installs this machine recorded and this machine's own registries. A row that read them
 * itself would ask the daemon twice per row; a store is read once, when its first row appears (again each time a list
 * is mounted afresh), again on `reload` (a Publish or an Uninstall on any row), and handed to every row that subscribes.
 *
 * A read that fails shows nothing: the row is still right, so each list falls back to empty on its own.
 */

import type { RegistryInstall, OwnedRegistry } from '../../../contract/wire/index.ts';
import type { RegistryClient } from '../../lib/registry-client.ts';
import { listRegistryInstalls } from './registry-installs-api.ts';
import { listRegistry } from './registries-api.ts';

export interface RegistryRowsSnapshot {
  readonly installs: readonly RegistryInstall[];
  readonly registries: readonly OwnedRegistry[];
  /** The registry one tap adds to, when the machine has made one. */
  readonly defaultRegistryId?: string;
}

const NO_INSTALLS: readonly RegistryInstall[] = [];
const NO_REGISTRIES: readonly OwnedRegistry[] = [];
const NOTHING_READ: RegistryRowsSnapshot = { installs: NO_INSTALLS, registries: NO_REGISTRIES };

/** Both lists of one machine, each empty when it cannot be read. `open` is how the client is reached. */
export async function readRegistryRows(open: () => Promise<RegistryClient>): Promise<RegistryRowsSnapshot> {
  const [installs, registries] = await Promise.all([
    open()
      .then(async api => await listRegistryInstalls(api))
      .then(list => list.installs)
      .catch(() => NO_INSTALLS),
    open()
      .then(async api => await listRegistry(api))
      .catch(() => undefined),
  ]);
  return {
    installs,
    registries: registries?.registries ?? NO_REGISTRIES,
    ...(registries?.defaultRegistryId === undefined ? {} : { defaultRegistryId: registries.defaultRegistryId }),
  };
}

/** The shape `useSyncExternalStore` takes, plus the reload every row's Publish and Uninstall asks for. */
export interface RegistryRowsStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly get: () => RegistryRowsSnapshot;
  readonly reload: () => void;
}

/**
 * A store that reads each time a list of rows is MOUNTED, when its first subscriber arrives (the rows that follow in
 * the same list share that read), and forgets what it read when the last one leaves: the store outlives the Skills
 * panel, and a list opened again must not show what an install or an uninstall made untrue while it was away. A late
 * answer to an older read is dropped, including one that comes back after the list left.
 */
export function createRegistryRowsStore(read: () => Promise<RegistryRowsSnapshot>): RegistryRowsStore {
  let snapshot = NOTHING_READ;
  let generation = 0;
  const listeners = new Set<() => void>();
  const reload = (): void => {
    generation += 1;
    const mine = generation;
    void read().then(next => {
      if (mine !== generation) return;
      snapshot = next;
      for (const listener of listeners) listener();
    });
  };
  return {
    subscribe: listener => {
      const first = listeners.size === 0;
      listeners.add(listener);
      if (first) reload();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        generation += 1;
        snapshot = NOTHING_READ;
      };
    },
    get: () => snapshot,
    reload,
  };
}
