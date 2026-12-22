/**
 * Which items of a publisher this browser's paired machines already installed, read from the install
 * records the machines keep (their provenance is what the machine VERIFIED). A publisher's signed list names
 * a withdrawn item by id only, so an installed one is matched by id and named from its own record.
 */

import type { RegistryInstall } from '../../../contract/wire/index.ts';
import { useCallback, useEffect, useState } from 'react';
import { listRegistryInstalls } from '../registries/registry-installs-api.ts';
import type { InstallHost } from '../registries/install-from-file-sheet.tsx';
import { useDaemonClient } from '../../lib/client-context.tsx';
import type { InstallMachine } from './shared-item-sheet.tsx';
import type { PulledInstall } from './publisher-pulls-model.ts';

/** Item id → the name the machine recorded, for one publisher's installs. */
export function installedNames(installs: readonly RegistryInstall[], publisher: string): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const install of installs) {
    if (install.provenance.source === 'registry' && install.provenance.publisher === publisher)
      names.set(install.provenance.itemId, install.provenance.name);
  }
  return names;
}

/** One install of an item on one paired machine, as that machine recorded it. */
export interface InstalledItem {
  /** The registry it came from: a publisher can list the same item id in several, and each is its own item. */
  readonly registryId: string;
  readonly name: string;
  readonly version: number;
  readonly install: RegistryInstall;
  readonly machine: InstallMachine;
}

/** One item of one registry: the key an installed copy is looked up by. */
export const installKey = (registryId: string, itemId: string): string => `${registryId}/${itemId}`;

/** The installs that came from ONE registry, by item id. */
export function inRegistry(
  items: ReadonlyMap<string, InstalledItem>,
  registryId: string,
): ReadonlyMap<string, InstalledItem> {
  const found = new Map<string, InstalledItem>();
  for (const [key, item] of items)
    if (item.registryId === registryId) found.set(key.slice(registryId.length + 1), item);
  return found;
}

/**
 * Registry id and item id → the install the store row speaks for. An item installed in several places shows the oldest
 * copy, since that is the one an update helps most; a tie keeps the first machine listed.
 */
export function installedItems(
  lists: readonly { readonly machine: InstallMachine; readonly installs: readonly RegistryInstall[] }[],
  publisher: string,
): ReadonlyMap<string, InstalledItem> {
  const items = new Map<string, InstalledItem>();
  for (const { machine, installs } of lists) {
    for (const install of installs) {
      const { provenance } = install;
      if (provenance.source !== 'registry' || provenance.publisher !== publisher) continue;
      const key = installKey(provenance.registryId, provenance.itemId);
      const held = items.get(key);
      if (held === undefined || provenance.version < held.version)
        items.set(key, {
          registryId: provenance.registryId,
          name: provenance.name,
          version: provenance.version,
          install,
          machine,
        });
    }
  }
  return items;
}

/** Every install of `publisher`, on every machine, each with the machine that holds it: a registry's and a signed link's. */
export function allFromPublisher(
  lists: readonly { readonly machine: InstallMachine; readonly installs: readonly RegistryInstall[] }[],
  publisher: string,
): readonly PulledInstall<InstallMachine>[] {
  return lists.flatMap(({ machine, installs }) =>
    installs
      .filter(
        install =>
          (install.provenance.source === 'registry' || install.provenance.source === 'link') &&
          install.provenance.publisher === publisher,
      )
      .map(install => ({ machine, install })),
  );
}

/**
 * What a paired machine installed from a publisher's REGISTRIES, one entry per install (an item on two machines is two),
 * for the screen that says the publisher ended access. A signed-link install is not in it: it came by link, not by this access.
 */
export function registryCopies(all: readonly PulledInstall<InstallMachine>[]): readonly InstalledItem[] {
  return all.flatMap(({ machine, install }) =>
    install.provenance.source === 'registry'
      ? [
          {
            registryId: install.provenance.registryId,
            name: install.provenance.name,
            version: install.provenance.version,
            install,
            machine,
          },
        ]
      : [],
  );
}

/** Item id → name, for the sentences that name an item only by its record. */
export function itemNames(items: ReadonlyMap<string, InstalledItem>): ReadonlyMap<string, string> {
  return new Map([...items].map(([itemId, item]) => [itemId, item.name]));
}

export interface InstalledFromPublisher {
  /** By registry and item id (`installKey`); `forRegistry` is the one registry's, by item id. */
  readonly items: ReadonlyMap<string, InstalledItem>;
  readonly forRegistry: (registryId: string) => ReadonlyMap<string, InstalledItem>;
  /** The paired machines whose records could not be read: what they hold is not in `all`, and the screen says so. */
  readonly unchecked: readonly InstallMachine[];
  /** Every install of this publisher on every machine (an item on two machines is two). */
  readonly all: readonly PulledInstall<InstallMachine>[];
  /** Reads the machines' records again, after a change. */
  readonly refresh: () => void;
}

/** What the paired machines installed from `publisher`. Empty until read, and where nothing can be read. */
export function useInstalledFromPublisher(
  publisher: string,
  machines: readonly InstallMachine[],
  host: InstallHost | undefined,
): InstalledFromPublisher {
  const routed = useDaemonClient();
  const createClient = host?.createClient ?? routed;
  const [items, setItems] = useState<ReadonlyMap<string, InstalledItem>>(() => new Map());
  const [all, setAll] = useState<readonly PulledInstall<InstallMachine>[]>([]);
  const [unchecked, setUnchecked] = useState<readonly InstallMachine[]>([]);
  const [reads, setReads] = useState(0);
  const refresh = useCallback(() => setReads(count => count + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` is the trigger; a change of the records asks for a new read
  useEffect(() => {
    if (machines.length === 0) {
      setItems(new Map());
      setAll([]);
      setUnchecked([]);
      return;
    }
    let live = true;
    void Promise.all(
      machines.map(async machine => {
        try {
          const { installs } = await listRegistryInstalls(await createClient(machine.connection));
          return { machine, installs: Array.isArray(installs) ? installs : [], read: true };
        } catch {
          return { machine, installs: [], read: false };
        }
      }),
    ).then(lists => {
      if (!live) return;
      setItems(installedItems(lists, publisher));
      setAll(allFromPublisher(lists, publisher));
      setUnchecked(lists.filter(list => !list.read).map(list => list.machine));
    });
    return () => {
      live = false;
    };
  }, [machines, createClient, publisher, reads]);
  const forRegistry = useCallback((registryId: string) => inRegistry(items, registryId), [items]);
  return { items, forRegistry, unchecked, all, refresh };
}
