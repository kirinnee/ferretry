import type { Inventory } from '../client/inventory.ts';
import type { SurfaceEntry } from './registry.ts';

/**
 * SIMPLE MODE'S UI RULE (docs/simple-mode.md "What the chat shows"): a chat-set plugin that says `simpleModeUi: 'hidden'`
 * draws none of its own UI on a machine that says it runs in simple mode. "Its own UI" is what its manifest's `ui` section
 * declares: screens, panels, settings tabs, renderers, layouts, themes. Everything else the plugin gives the app (the shell
 * parts a connection or a pairing walk needs, its client, its routes) is not UI of this kind and stays.
 */

/** Whether `inventory` (one machine's plugin list) says to hide `entry`'s UI: the machine runs in simple mode and the plugin asked. */
export function hidesUi(entry: SurfaceEntry, inventory: Inventory | undefined): boolean {
  return inventory?.kind === 'read' && inventory.simpleMode === true && entry.manifest.simpleModeUi === 'hidden';
}

const STRIPPED = new WeakMap<SurfaceEntry, SurfaceEntry>();

/**
 * The entry with no `ui`. One object per entry for good, so the views built from a listing are stable between reads
 * (a listing re-draws what is offered only when its entries change).
 */
export function withoutUi(entry: SurfaceEntry): SurfaceEntry {
  const known = STRIPPED.get(entry);
  if (known !== undefined) return known;
  const { ui: _hidden, ...manifest } = entry.manifest;
  const stripped: SurfaceEntry = { ...entry, manifest };
  STRIPPED.set(entry, stripped);
  return stripped;
}
