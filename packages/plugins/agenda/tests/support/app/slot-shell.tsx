/**
 * A SHELL THAT PLACES PANELS IN SLOTS, for a suite of the Agenda alone: it says which plugins the machine lists, holds the panels a
 * test puts in a slot (what Board or Topics would contribute) and gives another plugin's screen an address. Nothing of a real shell is
 * here beyond that, and no other plugin's code.
 */

import { ShellContext } from '@ferretry/app/testing/shell';
import type { ReactNode } from 'react';

/** One panel placed in a slot: the plugin and id it is declared under, and what it draws (the slot's props in). */
interface PlacedPanel {
  readonly plugin: string;
  readonly id: string;
  readonly view: (props: Record<string, unknown>) => ReactNode;
}

export interface SlotShellProps {
  /** Plugins this machine SAYS are switched off. */
  readonly off?: readonly string[];
  /** The panels each slot holds, by slot name. */
  readonly panels?: Readonly<Record<string, readonly PlacedPanel[]>>;
  /** The address of another plugin's screen (none: no plugin declares it). */
  readonly href?: (
    daemon: string,
    plugin: string,
    screen: string,
    params?: Readonly<Record<string, string>>,
  ) => string | undefined;
  readonly children: ReactNode;
}

const PLUGINS = ['agenda', 'board', 'loops', 'topics'] as const;

export function SlotShell({ off = [], panels = {}, href, children }: SlotShellProps) {
  const everyPanel = Object.values(panels).flat();
  const surfaces = PLUGINS.map(id => ({ id, manifest: {} }));
  const shell = {
    runtime: {
      surfaces,
      listedSurfaces: () => surfaces.filter(({ id }) => !off.includes(id)),
      standing: () => ({ state: 'allowed' }),
      appHook: (): unknown => undefined,
      deviceSync: (): undefined => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      pluginOff: () => false,
      uiHidden: () => false,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: (_daemon: string, plugin: string) => ({
        kind: 'ready',
        panels: Object.fromEntries(
          everyPanel.filter(panel => panel.plugin === plugin).map(panel => [panel.id, panel.view]),
        ),
      }),
    },
    views: { screens: { get: (key: string) => ({ key }) } },
    routes: {
      href: (ref: { key: string }, params: Readonly<Record<string, string>>, daemon: string) => {
        const [plugin = '', screen = ''] = ref.key.split('.');
        return href?.(daemon, plugin, screen, params);
      },
    },
    plan: {
      named: () => undefined,
      panels: (slot: string) =>
        (panels[slot] ?? []).map((panel, order) => ({ plugin: panel.plugin, id: panel.id, slot, order })),
    },
  } as never;
  return <ShellContext.Provider value={shell}>{children}</ShellContext.Provider>;
}
