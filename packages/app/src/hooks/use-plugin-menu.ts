import type { ContextMenuTarget } from '@ferretry/kernel/manifest';
import { useMemo, useSyncExternalStore } from 'react';
import { useOptionalShell } from '../shell/context.tsx';
import type { ContextMenuItem } from '../ui/context-menu.tsx';
import type { LoadedPlugin } from '../loading/daemon-loader.ts';
import type { HookBus } from './bus.ts';
import { menuEntries } from './menu-entries.ts';

/** The group label the app draws above every plugin's rows in one of its menus. */
export const PLUGIN_GROUP = 'From plugins';

const NEVER = () => () => undefined;
const ZERO = () => 0;
const NONE: readonly ContextMenuItem[] = [];

/** The rows for one menu: pure over the daemon's loaded plugins and the bus that can answer for them. */
export function pluginMenuItems(
  plugins: readonly LoadedPlugin[],
  bus: Pick<HookBus, 'available' | 'select'>,
  daemon: string,
  target: ContextMenuTarget,
  subject?: string,
): readonly ContextMenuItem[] {
  return menuEntries(plugins, target, plugin => bus.available(daemon, plugin)).map((entry, index) => ({
    key: `plugin:${entry.plugin}:${entry.decl}`,
    label: entry.label,
    // Who supplied the words is said by the APP on every row (the plugin's id as this machine lists it, never text the
    // plugin wrote), under a group heading the app draws, so a plugin row is never taken for one of the app's own acts.
    detail: entry.plugin,
    ...(index === 0 ? { separatorBefore: true, heading: PLUGIN_GROUP } : {}),
    onSelect: () => bus.select(daemon, entry.plugin, entry.decl, subject),
  }));
}

/**
 * The rows the plugins of `daemon` add to one of the app's menus. The app draws them in its own menu; a click tells the
 * contributing plugin its own local id and `subject`, and nothing is waited for. No plugin on the daemon, or none with a
 * live frame, adds nothing, and the menu is exactly what it was.
 */
export function usePluginMenuItems(
  daemon: string | undefined,
  target: ContextMenuTarget,
  subject?: string,
): readonly ContextMenuItem[] {
  const runtime = useOptionalShell()?.runtime;
  const hub = runtime?.loading;
  const bus = runtime?.hooks;
  const hubVersion = useSyncExternalStore(hub?.subscribe ?? NEVER, hub?.version ?? ZERO);
  const busVersion = useSyncExternalStore(bus?.subscribe ?? NEVER, bus?.version ?? ZERO);
  return useMemo(() => {
    // The versions are what move when a list, a description or a frame's liveness changes.
    void hubVersion;
    void busVersion;
    if (daemon === undefined || hub === undefined || bus === undefined) return NONE;
    return pluginMenuItems(hub.plugins(daemon), bus, daemon, target, subject);
  }, [daemon, target, subject, hub, bus, hubVersion, busVersion]);
}
