/**
 * What the Skills and MCP lists read once so every row can say where its item stands in registries: the
 * installs this machine recorded (matched to a row by kind and name) and this machine's own registries
 * (matched by source). A read that fails shows nothing: the row is still right. The row itself is
 * `registry-item-row.tsx`.
 */

import type { RegistryInstall, OwnedRegistry } from '../../../contract/wire/index.ts';
import { PanelSlot } from '@ferretry/app';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { REGISTRY_ADD_LIST_SLOT } from '../../../contract/slots.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { AddRegistryFromLink } from './add-from-link.tsx';
import { type RegistryRowsStore, createRegistryRowsStore, readRegistryRows } from './registry-rows-store.ts';
import { RegistryMoreMenu } from './registry-more-menu.tsx';
import { type RegistryClientFactory, type RegistryFeatures, ALL_REGISTRY_FEATURES } from './registries-api.ts';
import { InstallFromFileSheet } from './install-from-file-sheet.tsx';
import { MarketplaceSites } from '../sites/marketplace-sites.tsx';

/** Which machine the rows belong to. `createClient` is a test and harness seam. */
export interface RegistryRowsHost {
  readonly connection: DaemonConnection;
  readonly createClient?: RegistryClientFactory;
  /** A seam for tests and the harness: which row features to offer. Every feature by default (no negotiation). */
  readonly features?: RegistryFeatures;
}

export interface RegistryRowsRead {
  readonly installs: readonly RegistryInstall[];
  readonly registries: readonly OwnedRegistry[];
  /** The registry one tap adds to, when the machine has made one. */
  readonly defaultRegistryId?: string;
  readonly features: RegistryFeatures;
  readonly reload: () => void;
}

/** What one store says, as the row reads it: the lists, the features on offer and the reload a Publish or Uninstall asks for. */
export function useRegistryRowsStore(
  store: RegistryRowsStore,
  features: RegistryFeatures = ALL_REGISTRY_FEATURES,
): RegistryRowsRead {
  const snapshot = useSyncExternalStore(store.subscribe, store.get);
  return { ...snapshot, features, reload: store.reload };
}

/** The installs and registries of this machine, read again on `reload`. Each is empty until read, and when it cannot be read. */
export function useRegistryRows(host: RegistryRowsHost | undefined): RegistryRowsRead {
  const routed = useDaemonClient();
  const connection = host?.connection;
  const createClient = host?.createClient ?? routed;
  const store = useMemo(
    () =>
      createRegistryRowsStore(async () =>
        connection === undefined
          ? { installs: [], registries: [] }
          : await readRegistryRows(async () => await createClient(connection)),
      ),
    [connection, createClient],
  );
  return useRegistryRowsStore(store, host?.features);
}

/**
 * The paste field, the file install and the public lists a plugin offers, as one block: the top of Sharing › Subscriptions.
 */
export function AddRegistryEntry({ host }: { readonly host: RegistryRowsHost }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-xs" data-registry-add-entry="">
      <AddRegistryFromLink />
      <div>
        <RegistryMoreMenu onInstallFromFile={() => setOpen(true)} />
      </div>
      {/* The public lists this machine can read for Find: each is its own plugin's row, in the order the manifests give. */}
      <PanelSlot daemon={host.connection.daemonId} slot={REGISTRY_ADD_LIST_SLOT} />
      <MarketplaceSites
        connection={host.connection}
        {...(host.createClient === undefined ? {} : { createClient: host.createClient })}
      />
      {open ? (
        <InstallFromFileSheet
          connection={host.connection}
          onClose={() => setOpen(false)}
          {...(host.createClient === undefined ? {} : { host: { createClient: host.createClient } })}
        />
      ) : null}
    </div>
  );
}
