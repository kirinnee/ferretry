/**
 * A SHELL FOR THE TOPIC PAGE: the stand-in the page needs to say which plugins are switched off on the machine, to place the panels other
 * plugins contribute to its slots, and to give another plugin's screen an address. Nothing of a real shell is here beyond that.
 */

import { ShellContext } from '@ferretry/app/testing';
import { type ReactNode, useEffect } from 'react';

/** One panel placed in a slot: the plugin and id it is declared under, and what it draws (the page's props in). */
interface TopicPanel {
  readonly plugin: string;
  readonly id: string;
  readonly view: (props: Record<string, unknown>) => ReactNode;
}

/** Board's health line, as far as the page needs it: it says that the topic has tasks and watches. */
function HoldsAll({ onHolds }: Record<string, unknown>) {
  useEffect(() => {
    (onHolds as (holds: { tasks: boolean; watches: boolean }) => void)({ tasks: true, watches: true });
  }, [onHolds]);
  return null;
}
export const HOLDS_ALL = { 'agenda.topic-health': [{ plugin: 'board', id: 'topic-health', view: HoldsAll }] };

/** The plugins a topic page asks about. */
const TOPIC_PLUGINS = ['agenda', 'board', 'loops', 'topics'] as const;

export interface TopicShellProps {
  /** Plugins this machine SAYS are switched off. */
  readonly off?: readonly string[];
  /** What the shell's app hooks answer, by hook name (none: no plugin offers it). */
  readonly hooks?: Readonly<Record<string, unknown>>;
  /** The panels each slot holds, by slot name. */
  readonly panels?: Readonly<Record<string, readonly TopicPanel[]>>;
  /** The address of another plugin's screen (none: no plugin declares it). */
  readonly href?: (
    daemon: string,
    plugin: string,
    screen: string,
    params?: Readonly<Record<string, string>>,
  ) => string | undefined;
  readonly children: ReactNode;
}

export function TopicShell({ off = [], hooks = {}, panels = {}, href, children }: TopicShellProps) {
  const everyPanel = Object.values(panels).flat();
  const surfaces = [...new Set<string>([...TOPIC_PLUGINS, ...everyPanel.map(panel => panel.plugin)])].map(id => ({
    id,
  }));
  const shell = {
    runtime: {
      surfaces,
      listedSurfaces: () => surfaces.filter(({ id }) => !off.includes(id)),
      standing: () => ({ state: 'allowed' }),
      appHook: (_daemon: string, name: string): unknown => hooks[name],
      deviceSync: (): undefined => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      pluginOff: () => false,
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
