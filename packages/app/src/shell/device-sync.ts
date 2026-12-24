/**
 * THE ONE DEVICE SYNC OF A MACHINE, IN THE SHELL. Each connected machine has exactly one {@link SyncStore} (the sealed copy,
 * the one link, the one retry owner); a screen reaches it through {@link DeviceSync} and never builds a second. The shell makes
 * it when it opens the machine's client and ends it when the machine is unpaired or refuses this device.
 *
 * LIFE. Made, not started. The first screen that wants it ({@link DeviceSync.acquire}) starts it: the sealed copy is read and is
 * on screen before the machine says a word, then the link is dialled. When the last screen lets go it stops after a short
 * grace, so a quick switch between machines keeps the link. A wipe of the machine's held store (a refusal, a standing that
 * moved) reaches the store through `wiped`; an unpair forgets it. While the tab rests (`./tab-rest.ts`) the link is let go, and
 * dialled again the moment it is shown: every copy is resumed from the version held, so what was missed comes once.
 *
 * ONE CHOICE, MADE ONCE: {@link SyncMode}. A machine that cannot serve the stream (an older daemon, a device without
 * `fleet.use`) refuses it; the mode then becomes `polled` for as long as this page lives, so a screen asks the way it
 * always did and no render decides again. It returns to `sync` only on a person's retry or when this device's standing on
 * the machine changes (a grant widened).
 */

import type { JsonValue } from '@ferretry/std';
import type { SocketListeners, TransportSocket } from '../client/transport.ts';
import { browserDraftStores, type DraftStores } from '../storage/held-drafts.ts';
import { browserHeldStores, type DeviceHeldStore, type HeldStores } from '../storage/held-store.ts';
import type { DaemonClient } from '../client/daemon-client.ts';
import { IndexedDbSyncCache, MemorySyncCache, type SyncCache } from '../sync/cache.ts';
import type { SyncTransport, TimerPort, WakePort } from '../sync/resume.ts';
import { SyncStore } from '../sync/store.ts';
import { documentTabRest, type TabRest } from './tab-rest.ts';

/** Where a screen reads from: the sync stream, or the requests it always made. */
export type SyncMode = 'sync' | 'polled';

/** How long the link stays up after the last screen lets go. */
export const SYNC_GRACE_MS = 30_000;

/** What a machine's sync needs from the page it runs in; the browser's are {@link browserSyncPorts}. */
export interface SyncPorts {
  readonly cache: SyncCache;
  readonly timers: TimerPort;
  readonly wake: WakePort;
  /** Whether the tab rests. Absent, the link is kept however long the tab is hidden. */
  readonly tab?: Pick<TabRest, 'resting' | 'subscribe'>;
  readonly now: () => number;
  readonly random: () => number;
}

export interface DeviceSyncDeps {
  readonly daemonId: string;
  readonly ports: SyncPorts;
  /** Opens the machine's `GET /v1/sync` stream, through the machine's own client. */
  readonly socket: (listeners: SocketListeners) => TransportSocket;
  /** Whether a structured refusal on the stream means "unlock this machine first". */
  /** The person pressed Unlock on a screen that draws this machine: the shell's one passkey step (the bar's button), for this machine. */
  readonly unlock?: () => Promise<boolean>;
  readonly needsUnlock: (refusal: { readonly status: number; readonly body: unknown }) => boolean;
  /** Told when the machine's held store is wiped: what this device kept of the machine must go. */
  readonly wiped?: (listener: () => void) => () => void;
}

export interface DeviceSync {
  readonly store: SyncStore;
  mode(): SyncMode;
  subscribeMode(listener: () => void): () => void;
  /**
   * What this app can read of a kind of object (the text before the first `:` of its id): a document that does not pass never
   * moves the resume version (the object is `unreadable`, then `unsupported`). Set before the first follow of the kind; the
   * first one stands.
   */
  register(kind: string, validate: (value: JsonValue) => boolean): void;
  /** A screen wants the stream: starts it if nobody else has. Returns the release. */
  acquire(): () => void;
  /** The screen found the stream unusable for what it needs (a refused or gone object): ask the old way from now on. */
  fallBack(): void;
  /** A person pressed Unlock beside a locked list: the same step as the shell bar's button, for this machine. */
  unlock(): Promise<boolean>;
  /** A person asked to try the stream again. */
  retry(): void;
  /** This device's standing on the machine changed: a refusal may no longer hold. */
  standingChanged(): void;
  /** What the machine's grants say now about `fleet.use`: a grant that comes back is a change of standing. */
  fleetUse(authority: { readonly kind: string }): void;
  /** The machine's unlock need was re-read: once it is gone (a confirmed unlock) a stream that waited on it dials again. */
  unlocked(settled: boolean): void;
  /** The machine is unpaired: stop the link and forget every copy, here and in the cache. */
  forget(): Promise<void>;
  /** The machine refused this device: stop the link (the copies were wiped with the held store). */
  stop(): Promise<void>;
  /** This one is being replaced by a new one for the same machine: stop the link, drop its memory and its wipe listener; the saved copy stays. */
  dispose(): Promise<void>;
}

export function createDeviceSync(deps: DeviceSyncDeps): DeviceSync {
  let fleetUseOpen: boolean | undefined;
  const kinds: Record<string, { requestIds(row: JsonValue): readonly string[]; validate(value: JsonValue): boolean }> =
    {};
  const transport: SyncTransport = { socket: (_path, listeners) => deps.socket(listeners) };
  const store = new SyncStore({
    daemonId: deps.daemonId,
    transport,
    cache: deps.ports.cache,
    timers: deps.ports.timers,
    wake: deps.ports.wake,
    now: deps.ports.now,
    random: deps.ports.random,
    needsUnlock: deps.needsUnlock,
    kinds,
    ...(deps.wiped === undefined ? {} : { wiped: deps.wiped }),
  });
  const listeners = new Set<() => void>();
  let mode: SyncMode = 'sync';
  let holders = 0;
  let started: Promise<void> | undefined;
  let cancelGrace: (() => void) | undefined;
  const setMode = (next: SyncMode): void => {
    if (mode === next) return;
    mode = next;
    for (const listener of [...listeners]) listener();
  };
  // A stream the machine refuses is not asked for again by the clock: the screen asks the old way, once, for good.
  store.subscribe(() => {
    if (store.link() === 'refused') setMode('polled');
  });
  const { tab } = deps.ports;
  const resting = (): boolean => tab?.resting() === true;
  const start = (): void => {
    started ??= resting() ? Promise.resolve() : store.start();
  };
  // `started` says that a screen wants the stream, resting or not: what a rest let go comes back for whoever still wants it.
  const leaveTab = tab?.subscribe(() => {
    if (started === undefined) return;
    if (!resting()) started = store.start();
    else void started.then(() => (resting() ? store.rest() : undefined));
  });
  return {
    store,
    register: (kind, validate) => {
      kinds[kind] ??= { requestIds: () => [], validate };
    },
    mode: () => mode,
    subscribeMode: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    acquire: () => {
      holders += 1;
      cancelGrace?.();
      cancelGrace = undefined;
      start();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holders -= 1;
        if (holders > 0) return;
        cancelGrace = deps.ports.timers.after(SYNC_GRACE_MS, () => {
          cancelGrace = undefined;
          const was = started;
          started = undefined;
          void was?.then(() => store.stop());
        });
      };
    },
    fallBack: () => setMode('polled'),
    unlock: async () => (await deps.unlock?.()) === true,
    retry: () => {
      setMode('sync');
      if (holders > 0) start();
      store.retry();
    },
    standingChanged() {
      if (mode === 'polled') this.retry();
    },
    fleetUse(authority) {
      const open = authority.kind === 'open';
      const was = fleetUseOpen;
      fleetUseOpen = open;
      if (open && was === false) this.standingChanged();
    },
    unlocked: settled => {
      if (settled && store.link() === 'locked') store.retry();
    },
    forget: async () => {
      cancelGrace?.();
      leaveTab?.();
      await store.forget();
    },
    stop: async () => {
      cancelGrace?.();
      leaveTab?.();
      await store.stop();
    },
    dispose: async () => {
      cancelGrace?.();
      leaveTab?.();
      await store.dispose();
    },
  };
}

/** The machine's Device Sync over its connected client: the stream is its kernel socket, an unlock is the shell's own step. */
export function deviceSyncOver(
  ports: SyncPorts,
  daemonId: string,
  client: DaemonClient,
  held: DeviceHeldStore | undefined,
  unlock: () => Promise<boolean>,
): DeviceSync {
  return createDeviceSync({
    daemonId,
    ports,
    socket: listeners => {
      const opened = client.forPackage('kernel').socket;
      if (opened === undefined) throw new TypeError('this client opens no sockets');
      return opened('GET /v1/sync', {}, listeners);
    },
    needsUnlock: refusal => client.streamLocked(refusal),
    unlock,
    ...(held === undefined ? {} : { wiped: listener => held.onWipe(listener) }),
  });
}

/** The page's own ports: IndexedDB under the machine's held-store vault (memory where there is none), timers, and the wake signals. */
export function browserSyncPorts(
  page: {
    readonly indexedDB?: IDBFactory;
    readonly document: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
    readonly addEventListener: Window['addEventListener'];
    readonly removeEventListener: Window['removeEventListener'];
  },
  held: HeldStores | null,
  now: () => number,
): SyncPorts {
  const cache: SyncCache =
    held !== null && page.indexedDB !== undefined
      ? new IndexedDbSyncCache(page.indexedDB, daemonId => held.for(daemonId))
      : new MemorySyncCache();
  return {
    cache,
    tab: documentTabRest(),
    now,
    random: Math.random,
    timers: {
      after: (ms, run) => {
        const handle = setTimeout(run, ms);
        return () => clearTimeout(handle);
      },
    },
    wake: {
      onWake: listener => {
        const visible = (): void => {
          if (page.document.visibilityState === 'visible') listener();
        };
        page.document.addEventListener('visibilitychange', visible);
        page.addEventListener('online', listener);
        return () => {
          page.document.removeEventListener('visibilitychange', visible);
          page.removeEventListener('online', listener);
        };
      },
    },
  };
}

/**
 * What the page keeps of each machine, made together because Device Sync's cache is sealed with the held store's own vault:
 * the held reads (none where IndexedDB is refused), Device Sync's ports, and the unsaved file drafts (a store of their own:
 * they outlive a standing change).
 */
export function browserDeviceStores(
  page: Parameters<typeof browserSyncPorts>[0],
  now: () => number,
): { readonly held: HeldStores | null; readonly sync: SyncPorts; readonly drafts: DraftStores | null } {
  const held = browserHeldStores(page, now);
  return { held, sync: browserSyncPorts(page, held, now), drafts: browserDraftStores(page, now) };
}
