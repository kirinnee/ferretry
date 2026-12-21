import type { PluginClientBridges, PluginInventoryEntry } from '../contract/ports/plugins.ts';
import type { Manifest } from '../manifest/index.ts';

/** Sorted and unique, so one release always describes a package in the same bytes. */
const names = (values: readonly string[]): readonly string[] => [...new Set(values)].toSorted();

/**
 * What one package's OWN manifest declares a client half can reach, with the packages whose contracts it consumes (the
 * generated registry knows those: they come from the package graph and its imports, which no manifest states).
 */
export function clientBridgesOf(manifest: Manifest, consumes: readonly string[]): PluginClientBridges {
  return {
    consumes: names(consumes),
    routes: names((manifest.actions?.routes ?? []).map(route => route.key)),
    sockets: names((manifest.actions?.sockets ?? []).map(socket => socket.key)),
    events: names([...(manifest.data?.publishes ?? []), ...(manifest.data?.subscribes ?? [])].map(event => event.name)),
  };
}

/** What only the build knows about a package: the generated registry's answers. */
export interface PluginBuildFacts {
  readonly clientHash?: (id: string) => string | undefined;
  readonly clientConsumes?: (id: string) => readonly string[] | undefined;
}

/** One package as the plugins port lists it. `status` is the boot record's, absent for a package with none. */
export function inventoryEntry(
  manifest: Manifest,
  status: string | undefined,
  build: PluginBuildFacts,
): PluginInventoryEntry {
  const clientHash = build.clientHash?.(manifest.id);
  const consumes = build.clientConsumes?.(manifest.id);
  return {
    id: manifest.id,
    version: manifest.version,
    core: manifest.core,
    on: status === 'serving' || status === 'skeleton' || status === 'damaged',
    ...(clientHash === undefined ? {} : { clientHash }),
    ...(consumes === undefined ? {} : { bridges: clientBridgesOf(manifest, consumes) }),
    networkHosts: (manifest.permissions?.network ?? []).filter((entry): entry is string => typeof entry === 'string'),
  };
}
