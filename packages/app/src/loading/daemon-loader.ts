import type { ListVerdict, PluginListEntry, VerifiedPluginList } from './plugin-list.ts';
import type { Resolution } from './resolver.ts';
import type { Described } from './wall-wire.ts';

/**
 * THE LOADER OF ONE DAEMON: reads that daemon's signed plugin list, verifies it against the key this device paired with,
 * resolves every entry (`resolver.ts`), tells the daemon's client which added plugins run here, and keeps the result as
 * one snapshot the screens read. A change of the list (the daemon's `plugin-host.list-changed`, a reconnect) is a
 * {@link refresh}: the snapshot is replaced in place, so a panel whose half changed swaps its frame and nothing else
 * reloads — and a half whose hash did not change keeps its frame.
 *
 * WHAT A FAILURE DOES. A list that could not be READ (no connection, a timeout) is no verdict: the last good snapshot
 * stays. A list that was read and REFUSED (not this daemon's key, a bad signature) is a verdict: nothing fetched from that
 * daemon runs, and the sentence says why. Only a verified list is ever acted on.
 */

export interface LoadedPlugin {
  readonly entry: PluginListEntry;
  readonly resolution: Resolution;
  /**
   * What a FETCHED half says about itself (its title and the panels it offers), read by a hidden frame once. `failed`
   * when the half did not build there: the plugin is listed with the sentence and draws nothing.
   */
  readonly described?: Described | { readonly failed: string };
}

type LoaderStatus = 'unread' | 'ready' | 'refused';

export interface LoaderSnapshot {
  readonly status: LoaderStatus;
  /** One sentence when `refused`, or when the last read failed on the way. */
  readonly why?: string;
  readonly signedAt?: string;
  readonly plugins: readonly LoadedPlugin[];
}

export interface DaemonLoaderPorts {
  /**
   * Whether the daemon may be asked for its list NOW. Read at the start of every run, the queued one included, because the
   * daemon's standing can change while a read is in flight: one blocked whole since the refresh was asked is not asked.
   */
  readonly mayRead: () => boolean;
  readonly read: () => Promise<unknown>;
  readonly verify: (body: unknown) => Promise<ListVerdict>;
  readonly resolve: (list: VerifiedPluginList) => Promise<ReadonlyMap<string, Resolution>>;
  /** The ids of the ADDED plugins whose client half runs here now. */
  readonly running: (ids: readonly string[]) => void;
}

const UNREAD: LoaderSnapshot = Object.freeze({
  status: 'unread',
  plugins: Object.freeze([]) as readonly LoadedPlugin[],
});

export class DaemonLoader {
  #snapshot: LoaderSnapshot = UNREAD;
  readonly #listeners = new Set<() => void>();
  /** What each fetched half said about itself, by `<id>:<hash>`: kept across refreshes while the hash is the same. */
  readonly #described = new Map<string, NonNullable<LoadedPlugin['described']>>();
  #reading: Promise<void> | undefined;
  #again = false;
  #disposed = false;

  constructor(private readonly ports: DaemonLoaderPorts) {}

  get snapshot(): LoaderSnapshot {
    return this.#snapshot;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Reads, verifies and resolves again. A call while one is running asks for ONE more run after it. */
  refresh(): Promise<void> {
    if (this.#reading !== undefined) {
      this.#again = true;
      return this.#reading;
    }
    this.#reading = (async () => {
      try {
        do {
          this.#again = false;
          await this.#once();
        } while (this.#again && !this.#disposed);
      } finally {
        this.#reading = undefined;
      }
    })();
    return this.#reading;
  }

  async #once(): Promise<void> {
    // The one read boundary every run passes: a daemon that may not be asked now is not asked, and nothing held changes.
    if (!this.ports.mayRead()) return;
    let body: unknown;
    try {
      body = await this.ports.read();
    } catch (error) {
      // No answer is no verdict: what was loaded stays loaded, and the sentence says the read failed.
      const why =
        error instanceof Error && error.message !== ''
          ? error.message.slice(0, 200)
          : 'the plugin list could not be read';
      if (!this.#disposed) this.#set({ ...this.#snapshot, why });
      return;
    }
    const verdict = await this.ports.verify(body);
    if (this.#disposed) return;
    // The daemon's standing can change while a run is in flight: one blocked whole since the read passed is asked no half.
    if (!this.ports.mayRead()) return;
    if (!verdict.ok) {
      // A REFUSED list is a verdict: nothing from this daemon runs on its say-so.
      this.ports.running([]);
      this.#set({ status: 'refused', why: verdict.why, plugins: [] });
      return;
    }
    const resolved = await this.ports.resolve(verdict.list);
    if (this.#disposed) return;
    // ...and one blocked while its halves were being fetched runs none of them and changes nothing held.
    if (!this.ports.mayRead()) return;
    const plugins = verdict.list.entries.map((entry): LoadedPlugin => {
      const resolution = resolved.get(entry.id) ?? { kind: 'failed', why: 'This plugin could not be resolved.' };
      const described =
        resolution.kind === 'fetched' ? this.#described.get(`${entry.id}:${resolution.hash}`) : undefined;
      return described === undefined ? { entry, resolution } : { entry, resolution, described };
    });
    this.ports.running(
      plugins.filter(p => p.entry.origin === 'added' && p.resolution.kind === 'fetched').map(p => p.entry.id),
    );
    this.#set({ status: 'ready', signedAt: verdict.list.signedAt, plugins });
  }

  /** A hidden frame read a fetched half's manifest. */
  noteDescribed(id: string, hash: string, described: NonNullable<LoadedPlugin['described']>): void {
    this.#described.set(`${id}:${hash}`, described);
    this.#set({
      ...this.#snapshot,
      plugins: this.#snapshot.plugins.map(p =>
        p.entry.id === id && p.resolution.kind === 'fetched' && p.resolution.hash === hash ? { ...p, described } : p,
      ),
    });
  }

  dispose(): void {
    this.#disposed = true;
    this.ports.running([]);
    this.#listeners.clear();
  }

  #set(next: LoaderSnapshot): void {
    this.#snapshot = next;
    for (const listener of [...this.#listeners]) listener();
  }
}
