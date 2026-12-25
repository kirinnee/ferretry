import { useCallback, useSyncExternalStore } from 'react';
import type { SurfaceEntry } from '../surfaces/registry.ts';
import { useOptionalShell } from './context.tsx';
import type { DeviceSync } from './device-sync.ts';
import type { ShellRuntime } from './runtime.ts';

export type { AppHookContext, AppHookProvider, AppHookProviders } from '../surfaces/app-hooks.ts';

const noSubscription = (): (() => void) => () => undefined;

/** The machine's inventory has been read and does not list `plugin` for this device. */
const inventoryLacks = (runtime: ShellRuntime, daemon: string, plugin: string): boolean => {
  const standing = runtime.standing(daemon, plugin);
  return standing.state === 'blocked' && standing.reason === 'missing';
};

/**
 * Whether `plugin` is offered on `daemon`: false only once that machine's inventory says it is OFF, or that this device's
 * inventory does not hold it at all (`missing`: not built into that daemon, or none of it admitted to this device) — a
 * positive word each; unread, unreachable or a different build is still offered, so nothing blinks away while the
 * inventory loads. True outside a shell and with no daemon. A page that would draw a section only the plugin can serve
 * (Projects' Board switch and its per-domain file panels) leaves it out instead of saying "off" or failing a read.
 */
export function usePluginOffered(daemon: string | undefined, plugin: string): boolean {
  const runtime = useOptionalShell()?.runtime;
  const read = useCallback(
    () =>
      runtime === undefined ||
      daemon === undefined ||
      !runtime.surfaces.some(entry => entry.id === plugin) ||
      (runtime.listedSurfaces(daemon).some(entry => entry.id === plugin) && !inventoryLacks(runtime, daemon, plugin)),
    [runtime, daemon, plugin],
  );
  return useSyncExternalStore(runtime?.subscribe ?? noSubscription, read, read);
}

/**
 * Whether `daemon` SAYS `plugin` is switched off. Not the same as {@link usePluginOffered} being false: a machine that never heard of the
 * plugin (an older Ferretry, where the same work was still part of another plugin) has not switched it off. A page that would hide what
 * such a machine still does asks this one. False outside a shell, with no daemon and while the inventory is unread.
 */
export function usePluginOff(daemon: string | undefined, plugin: string): boolean {
  const runtime = useOptionalShell()?.runtime;
  const read = useCallback(
    () =>
      runtime !== undefined &&
      daemon !== undefined &&
      runtime.surfaces.some(entry => entry.id === plugin) &&
      !runtime.listedSurfaces(daemon).some(entry => entry.id === plugin),
    [runtime, daemon, plugin],
  );
  return useSyncExternalStore(runtime?.subscribe ?? noSubscription, read, read);
}

/**
 * The value the one installed provider gives for `name` on `daemon`, live (it appears once the provider may run there
 * and its client exists), or `undefined`: no shell, no daemon, no provider, two providers, or a provider not allowed
 * there. The value is the provider's: the offerer narrows it before it reads it. With `from` (a plugin id), a hook
 * another plugin provides is none: a shared action is read only from the plugin whose name it carries.
 */
export function useAppHook(daemon: string | undefined, name: string, from?: string): unknown {
  const runtime = useOptionalShell()?.runtime;
  const read = useCallback(
    () => (runtime === undefined || daemon === undefined ? undefined : runtime.appHook(daemon, name, from)),
    [runtime, daemon, name, from],
  );
  return useSyncExternalStore(runtime?.subscribe ?? noSubscription, read, read);
}

/**
 * The machine's one Device Sync (`shell/device-sync.ts`): its sealed copy and its stream. `undefined` outside a shell, for a
 * machine that is not connected, or where none was configured: the screen then asks the way it always did.
 */
export function useDeviceSync(daemon: string | undefined): DeviceSync | undefined {
  const runtime = useOptionalShell()?.runtime;
  const read = useCallback(
    () => (runtime === undefined || daemon === undefined ? undefined : runtime.deviceSync(daemon)),
    [runtime, daemon],
  );
  return useSyncExternalStore(runtime?.subscribe ?? noSubscription, read, read);
}

const NO_PLUGINS: readonly SurfaceEntry[] = [];

/**
 * Every plugin compiled into this app, on or off on any machine: its id, title, core flag and manifest. Settings › Plugins
 * joins it with a machine's own inventory (`GET /v1/plugins`) to say what each plugin is and who needs whom. Empty outside
 * a shell (a harness, a test); a test hands the list straight to the view instead.
 */
export function useCompiledPlugins(): readonly SurfaceEntry[] {
  return useOptionalShell()?.runtime.surfaces ?? NO_PLUGINS;
}
