import type { ContextMenuTarget } from '@ferretry/kernel/manifest';
import type { LoadedPlugin } from '../loading/daemon-loader.ts';

/** The most entries the plugins of one daemon add to one menu: a menu is the app's, not a place plugins crowd. */
export const MAX_ENTRIES_PER_MENU = 8;

export interface PluginMenuEntry {
  readonly plugin: string;
  readonly decl: string;
  readonly label: string;
}

/**
 * The entries the plugins of ONE daemon add to the menu for `target`, in a stable order: the declared order, then the
 * plugin, then the entry. Only a fetched plugin whose frame is live and not resting is listed (`available`), so a menu
 * never lists an entry nothing can answer. The labels were checked when the frame described itself.
 */
export function menuEntries(
  plugins: readonly LoadedPlugin[],
  target: ContextMenuTarget,
  available: (plugin: string) => boolean,
): readonly PluginMenuEntry[] {
  return plugins
    .flatMap(plugin => {
      const { described, resolution, entry } = plugin;
      if (resolution.kind !== 'fetched' || described === undefined || 'failed' in described) return [];
      if (!available(entry.id)) return [];
      return (described.hooks?.contextMenus ?? [])
        .filter(decl => decl.on === target)
        .map(decl => ({ plugin: entry.id, decl: decl.id, label: decl.label, order: decl.order ?? 0 }));
    })
    .sort((a, b) => a.order - b.order || a.plugin.localeCompare(b.plugin) || a.decl.localeCompare(b.decl))
    .slice(0, MAX_ENTRIES_PER_MENU)
    .map(({ plugin, decl, label }) => ({ plugin, decl, label }));
}
