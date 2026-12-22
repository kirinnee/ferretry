/** A scripted Layouts daemon for the Layout tab's tests: what it holds, every write in order, and a push. */
import { DaemonCallError } from '@ferretry/app';
import {
  COMPACT_LAYOUT,
  DEFAULT_LAYOUT,
  DEFAULT_THEME,
  type CurrentLayout,
  type LayoutList,
} from '../../contract/index.ts';
import { type LayoutsConnection, layoutsConnection } from '../../app/lib/layouts-connection.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';

/** What the tab reads: the layout in use (the owner's changes applied) and what can be switched to. */
export interface LayoutsRead {
  readonly current: CurrentLayout;
  readonly list: LayoutList;
}

export const listOf = (overrides: Partial<LayoutList> = {}): LayoutList => ({
  layouts: [
    { id: 'default', origin: 'built-in' },
    { id: 'compact', origin: 'built-in' },
  ],
  themes: [{ id: 'default', origin: 'built-in' }],
  current: { layout: 'default', theme: 'default' },
  ...overrides,
});

export const readOf = (current: Partial<CurrentLayout> = {}, list: LayoutList = listOf()): LayoutsRead => ({
  current: { layout: DEFAULT_LAYOUT, theme: DEFAULT_THEME, ...current },
  list,
});

export const compactRead = (): LayoutsRead =>
  readOf({ layout: COMPACT_LAYOUT }, listOf({ current: { layout: 'compact', theme: 'default' } }));

/** The daemon's own refusal of a layout that names a view that is not installed. */
export const refusal = (message: string): DaemonCallError =>
  new DaemonCallError(422, 'layout_invalid', 'that layout cannot be used', {
    issues: [{ path: 'nav.items', message }],
  });

/** The bodies the writes send. */
interface Body {
  readonly changes?: readonly { readonly path: string; readonly value: unknown }[];
  readonly layout?: string;
  readonly theme?: string;
  readonly id?: string;
}

export interface ScriptedLayouts {
  readonly connection: LayoutsConnection;
  /** Every write, as the verb it is (`set nav.side bottom`, `use compact`, `reset`). */
  readonly calls: string[];
  readonly reads: () => number;
  /** What the next read answers. */
  held: LayoutsRead;
  /** Make every read refuse with this. */
  readFails: Error | undefined;
  /** Make the next write refuse with this. */
  refuseWith: Error | undefined;
  /** Tell every listener the layout changed (the CLI or another device wrote). */
  push(): void;
  readonly listeners: () => number;
}

export function scriptedLayouts(initial: LayoutsRead = readOf()): ScriptedLayouts {
  const calls: string[] = [];
  const listeners = new Set<() => void>();
  let reads = 0;
  const script: ScriptedLayouts = {
    calls,
    reads: () => reads,
    held: initial,
    readFails: undefined,
    refuseWith: undefined,
    push: () => {
      for (const listener of listeners) listener();
    },
    listeners: () => listeners.size,
    connection: undefined as unknown as LayoutsConnection,
  };
  const write = (call: string): void => {
    calls.push(call);
    if (script.refuseWith !== undefined) {
      const error = script.refuseWith;
      script.refuseWith = undefined;
      throw error;
    }
  };
  /** The daemon behind the half's client: every route answers what the row's schema reads. */
  const client = {
    call: async (
      route: string,
      init: { readonly body?: Body; readonly params?: { readonly layoutId?: string } } = {},
    ) => {
      switch (route) {
        case 'GET /v1/layouts/current':
          if (script.readFails !== undefined) throw script.readFails;
          return { layout: script.held.current.layout, theme: script.held.current.theme };
        case 'GET /v1/layouts':
          reads += 1;
          if (script.readFails !== undefined) throw script.readFails;
          return script.held.list;
        case 'PATCH /v1/layouts/current':
          write((init.body?.changes ?? []).map(({ path, value }) => `set ${path} ${value}`).join(' + '));
          return { current: script.held.current.layout };
        case 'PUT /v1/layouts/current':
          write(`use ${init.body?.layout}`);
          return { current: script.held.current.layout };
        case 'PUT /v1/layouts/theme':
          write(`theme ${init.body?.theme}`);
          return { current: script.held.current.theme };
        case 'POST /v1/layouts/reset':
          write('reset');
          return { current: DEFAULT_LAYOUT };
        case 'POST /v1/layouts':
          write(`save ${init.body?.id}`);
          return { id: init.body?.id, origin: 'saved' };
        case 'DELETE /v1/layouts/:layoutId':
          write(`remove ${init.params?.layoutId}`);
          return { id: init.params?.layoutId, removed: true };
        default:
          throw new Error(`no such route ${route}`);
      }
    },
    subscribe: (_event: unknown, listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as PluginClient;
  return Object.assign(script, { connection: layoutsConnection(client) });
}
