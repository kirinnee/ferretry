import type { PluginInventoryEntry } from '@ferretry/kernel/contract';
import type { PluginListEntry, PluginState } from '../../contract/index.ts';
import { isSecurityPath } from '../../contract/index.ts';

/** The URL one client half is served at: the hash is in the path, so each version has an address of its own. */
export const clientUrl = (id: string, hash: string): string => `/v1/plugins/${id}/client/${hash}.js`;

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
 *
 * The list does NOT carry each package's `bridges` (its routes, sockets and events): no app code reads them, and they were
 * about four fifths of the bytes every app open and every reconnect fetches. The kernel's inventory still describes them; the
 * piece that first needs them asks for them separately.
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
