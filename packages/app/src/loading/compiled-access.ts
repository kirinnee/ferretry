import type { PluginClient } from '@ferretry/kernel/manifest';
import type { EventDef } from '@ferretry/kernel/contract';
import type { SurfaceEntry } from '../surfaces/registry.ts';
import type { PluginListEntry } from './plugin-list.ts';

/** Authority the signed app already compiled. A frame's description cannot add one entry to these sets. */
export interface CompiledAccess {
  readonly client: PluginClient;
  readonly routes: ReadonlySet<string>;
  readonly sockets: ReadonlySet<string>;
  readonly events: ReadonlyMap<string, EventDef>;
  /**
   * Which revision of the plugin this authority was compiled for (its listed version and half hash). A frame is bound to
   * the revision it was admitted under: when the list names another, the frame is refused, never moved onto it.
   */
  readonly revision?: string;
}

/**
 * The first P2 bridge knows compiled versions only. Unknown versions stay refused until the daemon-signed
 * capability descriptor exists; an added plugin keeps its separate own-prefix door and gets no compiled authority.
 */
export function compiledAccess(
  listed: PluginListEntry,
  surfaces: readonly SurfaceEntry[],
  client: PluginClient,
): CompiledAccess | undefined {
  const own = surfaces.find(entry => entry.id === listed.id);
  if (listed.origin !== 'in-tree' || listed.state !== 'running' || own?.manifest.version !== listed.version)
    return undefined;
  const owners = new Set([own.id, ...own.consumes]);
  const known = surfaces.filter(entry => owners.has(entry.id));
  // A compiled dependency that is absent is not a partially available capability list.
  if (known.length !== owners.size) return undefined;
  return {
    client,
    revision: `${listed.version}\u0000${listed.client?.hash ?? ''}`,
    routes: new Set(known.flatMap(entry => (entry.manifest.actions?.routes ?? []).map(route => route.key))),
    sockets: new Set(known.flatMap(entry => (entry.manifest.actions?.sockets ?? []).map(socket => socket.key))),
    events: new Map(
      known
        .flatMap(entry => [...(entry.manifest.data?.publishes ?? []), ...(entry.manifest.data?.subscribes ?? [])])
        .map(event => [event.name, event]),
    ),
  };
}
