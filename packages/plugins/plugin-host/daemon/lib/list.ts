import type { PluginClientBridges, PluginInventoryEntry } from '@ferretry/kernel/contract';
import type { ClientBridges, PluginListEntry, PluginState } from '../../contract/index.ts';
import { isSecurityPath } from '../../contract/index.ts';

/** The URL one client half is served at: the hash is in the path, so each version has an address of its own. */
export const clientUrl = (id: string, hash: string): string => `/v1/plugins/${id}/client/${hash}.js`;

/** The wire's own copy of a description: the port's arrays are read-only. */
const bridgesOf = (bridges: PluginClientBridges): ClientBridges => ({
  consumes: [...bridges.consumes],
  routes: [...bridges.routes],
  sockets: [...bridges.sockets],
  events: [...bridges.events],
});

/** What the list needs to know about one ADDED plugin. */
export interface AddedListFacts {
  readonly id: string;
  /** The approved version, or the one waiting when none was approved yet. */
  readonly version: string;
  readonly state: PluginState;
  readonly reason: string | undefined;
  /** The hash of the client half's bytes, when the approved copy has one built. */
  readonly clientHash: string | undefined;
}

/**
 * THE LIST (one for in-tree and added plugins): what each plugin is, in what state, and the hash of its client half, so an
 * app that already holds that hash uses it at once and any other fetches exactly that version.
 *
 * A security-path plugin lists no client half at all: pairing and the passkey screens run only from the signed app, and a
 * daemon never serves them. `chatSet` is always false here: the wave that sets it owns the flag.
 */
export function listEntries(
  inTree: readonly PluginInventoryEntry[],
  added: readonly AddedListFacts[],
): readonly PluginListEntry[] {
  const fromTree = inTree.map(
    (plugin): PluginListEntry => ({
      id: plugin.id,
      version: plugin.version,
      origin: 'in-tree',
      core: plugin.core,
      chatSet: false,
      state: plugin.on ? 'running' : 'stopped',
      ...(plugin.on ? {} : { reason: 'turned off' }),
      ...(plugin.clientHash === undefined || isSecurityPath(plugin.id)
        ? {}
        : { client: { hash: plugin.clientHash, url: clientUrl(plugin.id, plugin.clientHash) } }),
      // Every package is described, one with no half too: another half may consume it.
      ...(plugin.bridges === undefined ? {} : { bridges: bridgesOf(plugin.bridges) }),
    }),
  );
  const fromFolder = added.map(
    (plugin): PluginListEntry => ({
      id: plugin.id,
      version: plugin.version,
      origin: 'added',
      core: false,
      chatSet: false,
      state: plugin.state,
      ...(plugin.reason === undefined ? {} : { reason: plugin.reason }),
      ...(plugin.clientHash === undefined
        ? {}
        : { client: { hash: plugin.clientHash, url: clientUrl(plugin.id, plugin.clientHash) } }),
    }),
  );
  return [...fromTree, ...fromFolder].sort((a, b) => a.id.localeCompare(b.id));
}
