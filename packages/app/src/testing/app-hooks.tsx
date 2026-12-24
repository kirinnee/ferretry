import type { ReactNode } from 'react';
import { ShellContext, type ShellModel } from '../shell/context.tsx';
import type { DeviceSync } from '../shell/device-sync.ts';
import type { Authority } from '../shell/view-place.tsx';

const UNKNOWN: Authority = Object.freeze({ kind: 'unknown' });

/**
 * A shell that gives app hooks and nothing else, for a suite that mounts a plugin's REAL screen or panel to prove it is
 * wired to a hook (`useAppHook`). `provided` is what the one provider of each hook name would give on any daemon; a
 * name it does not hold is a hook nobody provides (`undefined`), exactly as the shell answers one. Nothing of a real
 * shell is here beyond that: a reader of anything else finds it missing, so use it only for a view that reads hooks.
 */
export function WithAppHooks({
  provided,
  onDaemon = {},
  sync,
  authority,
  children,
}: {
  readonly provided: Readonly<Record<string, unknown>>;
  /** What the provider gives on ONE daemon (id → name → value), over `provided`, for a suite of two machines. */
  readonly onDaemon?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** The Device Sync a machine has (none by default: a screen then asks the way it always did). */
  readonly sync?: (daemon: string) => DeviceSync | undefined;
  /** What this browser may do on every machine, for every capability (the shell's grants cache): none given reads as unknown, as before. */
  readonly authority?: Authority;
  readonly children: ReactNode;
}) {
  const shell = {
    runtime: {
      appHook: (daemon: string, name: string): unknown =>
        onDaemon[daemon] !== undefined && name in onDaemon[daemon] ? onDaemon[daemon][name] : provided[name],
      deviceSync: (daemon: string): DeviceSync | undefined => sync?.(daemon),
      subscribe: () => () => undefined,
      authority: (): Authority => authority ?? UNKNOWN,
      version: () => 0,
      // No plugin registers a surface here, so no one provides the shell's prose view and the Markdown fallback draws.
      surfaces: [],
    },
    // No plugin contributes a panel here, so a slot a view draws is empty (`PanelSlot` asks the plan).
    plan: { panels: () => [] },
    // No plugin declares a screen here, so an address a view asks the route table for is `undefined`, as in a bare shell.
    views: { screens: new Map() },
    routes: {
      href: () => {
        throw new Error('no screen');
      },
    },
  } as unknown as ShellModel;
  return <ShellContext.Provider value={shell}>{children}</ShellContext.Provider>;
}
