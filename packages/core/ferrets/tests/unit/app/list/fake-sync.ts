/**
 * A scripted Device Sync for the list suites: the objects a machine holds (as the screen reads them), the link's state, the
 * mode, and a count of what the screen did to it (acquired, followed, fell back, dropped the link).
 */
import type { DeviceSync, ObjectView, SyncMode } from '@ferretry/app';
import { type FerretSummary, toFleetRow } from '../../../../contract/index.ts';

type Link = 'stopped' | 'connecting' | 'open' | 'waiting' | 'refused' | 'locked';

export interface FakeSync {
  readonly sync: DeviceSync;
  readonly acquired: { count: number; released: number };
  readonly followed: string[];
  readonly registered: string[];
  readonly calls: { fallBack: number; retry: number; unlock: number; drops: string[] };
  /** Puts an object in (a new view each time, as the store makes one on every change). */
  readonly put: (id: string, over?: Partial<ObjectView>) => void;
  readonly setFleet: (ferrets: readonly FerretSummary[], over?: Partial<ObjectView>) => void;
  readonly setLink: (link: Link) => void;
  readonly setMode: (mode: SyncMode) => void;
  /** How many times the screen was told something moved. */
  readonly told: () => number;
}

export const fleetDocument = (ferrets: readonly FerretSummary[]): Record<string, unknown> =>
  Object.fromEntries(ferrets.map(ferret => [ferret.id, toFleetRow(ferret)]));

export function fakeSync(): FakeSync {
  const views = new Map<string, ObjectView>();
  const storeListeners = new Set<() => void>();
  const modeListeners = new Set<() => void>();
  let link: Link = 'open';
  let mode: SyncMode = 'sync';
  let told = 0;
  const acquired = { count: 0, released: 0 };
  const followed: string[] = [];
  const registered: string[] = [];
  const calls = { fallBack: 0, retry: 0, unlock: 0, drops: [] as string[] };
  const tell = (listeners: ReadonlySet<() => void>): void => {
    told += 1;
    for (const listener of listeners) listener();
  };
  const store = {
    get: (id: string) => views.get(id),
    link: () => link,
    follow: (id: string) => {
      followed.push(id);
      return () => undefined;
    },
    subscribe: (listener: () => void) => {
      storeListeners.add(listener);
      return () => storeListeners.delete(listener);
    },
  };
  const sync = {
    store,
    register: (kind: string) => {
      registered.push(kind);
    },
    mode: () => mode,
    subscribeMode: (listener: () => void) => {
      modeListeners.add(listener);
      return () => modeListeners.delete(listener);
    },
    acquire: () => {
      acquired.count += 1;
      return () => {
        acquired.released += 1;
      };
    },
    fallBack: () => {
      calls.fallBack += 1;
      mode = 'polled';
      tell(modeListeners);
    },
    unlock: async () => {
      calls.unlock += 1;
      return true;
    },
    retry: () => {
      calls.retry += 1;
    },
    standingChanged: () => undefined,
    unlocked: () => undefined,
    forget: async () => undefined,
    stop: async () => undefined,
  } as unknown as DeviceSync;
  const put = (id: string, over: Partial<ObjectView> = {}): void => {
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
    tell(storeListeners);
  };
  return {
    sync,
    acquired,
    followed,
    registered,
    calls,
    put,
    setFleet: (ferrets, over = {}) =>
      put('fleet:rows', { value: fleetDocument(ferrets) as ObjectView['value'], ...over }),
    setLink: next => {
      link = next;
      tell(storeListeners);
    },
    setMode: next => {
      mode = next;
      tell(modeListeners);
    },
    told: () => told,
  };
}
