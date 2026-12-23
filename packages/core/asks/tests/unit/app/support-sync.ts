/** A scripted Device Sync for the first page's question count: the objects a machine holds, the mode, and what the view did. */
import type { DeviceSync, ObjectView } from '@ferretry/app';
import type { JsonValue } from '@ferretry/std';

export interface ScriptedSync {
  readonly sync: DeviceSync;
  readonly followed: string[];
  readonly registered: string[];
  readonly put: (id: string, over?: Partial<ObjectView>) => void;
  readonly setMode: (mode: 'sync' | 'polled') => void;
  readonly setConnection: (connection: 'connecting' | 'live' | 'offline') => void;
}

export function scriptedSync(): ScriptedSync {
  const views = new Map<string, ObjectView>();
  const listeners = new Set<() => void>();
  const modeListeners = new Set<() => void>();
  let mode: 'sync' | 'polled' = 'sync';
  let connection: 'connecting' | 'live' | 'offline' = 'live';
  const followed: string[] = [];
  const registered: string[] = [];
  const sync = {
    store: {
      get: (id: string) => views.get(id),
      connection: () => connection,
      follow: (id: string) => {
        followed.push(id);
        return () => undefined;
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    register: (kind: string) => void registered.push(kind),
    acquire: () => () => undefined,
    mode: () => mode,
    subscribeMode: (listener: () => void) => {
      modeListeners.add(listener);
      return () => modeListeners.delete(listener);
    },
  } as unknown as DeviceSync;
  return {
    sync,
    followed,
    registered,
    put: (id, over = {}) => {
      views.set(id, {
        id,
        generation: 0,
        status: 'live',
        value: undefined,
        version: undefined,
        asOf: 1,
        gaps: [],
        more: false,
        ...over,
      });
      for (const listener of listeners) listener();
    },
    setConnection: next => {
      connection = next;
      for (const listener of listeners) listener();
    },
    setMode: next => {
      mode = next;
      for (const listener of modeListeners) listener();
    },
  };
}

/** A summary document as the daemon's source writes it: counts of the owner's open asks by kind. */
export const summaryOf = (kinds: Record<string, number>): JsonValue => ({
  owner: Object.values(kinds).reduce((sum, n) => sum + n, 0),
  ferret: 0,
  snoozed: 0,
  kinds,
});
