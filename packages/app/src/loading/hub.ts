import { slotOpenToFetched } from './claims.ts';
import { DaemonLoader, type LoadedPlugin } from './daemon-loader.ts';
import { DaemonWall, type FetchedPluginPort } from './wall.ts';
import type { ListVerdict, PluginListEntry, VerifiedPluginList } from './plugin-list.ts';
import { resolveList, type ResolverPorts } from './resolver.ts';
import type { CompiledAccess } from './compiled-access.ts';

/**
 * THE LOADING HUB: one {@link DaemonLoader} and one {@link DaemonWall} per paired daemon, and the one change signal the
 * screens read. A daemon's wall is made once with ITS OWN port (`DaemonClient.fetchedPort()`); no API of the hub takes a
 * second daemon's port or lets a frame choose which daemon it speaks to — a frame is opened from `wallOf(daemon)` and from
 * nowhere else, which is the whole of "daemon A's code cannot reach daemon B".
 */

/** What the shell gives the hub for ONE daemon's connection. */
export interface DaemonLoadingPorts {
  /** Whether the daemon may be asked for its list now (not blocked whole); read before every read. */
  readonly mayReadList: () => boolean;
  readonly readList: () => Promise<unknown>;
  readonly readHalf: (url: string) => Promise<Uint8Array | undefined>;
  readonly running: (ids: readonly string[]) => void;
  readonly port: FetchedPluginPort;
  /** Optional compiled-version door; the loader, not the frame, selects the signed entry it is bound to. */
  readonly compiled?: (entry: PluginListEntry) => CompiledAccess | undefined;
  /** Calls the listener when the daemon says its list changed; returns the way to stop. */
  readonly onListChanged: (listener: () => void) => () => void;
}

/** What is the same for every daemon. */
export interface HubOptions {
  readonly resolver: Omit<ResolverPorts, 'fetchHalf'>;
  readonly verify: (daemon: string, body: unknown) => Promise<ListVerdict>;
}

interface Attached {
  readonly loader: DaemonLoader;
  readonly wall: DaemonWall;
  readonly stop: () => void;
}

const NO_PLUGINS: readonly LoadedPlugin[] = [];

export class LoadingHub {
  readonly #attached = new Map<string, Attached>();
  readonly #listeners = new Set<() => void>();
  /** The newest `signedAt` each daemon's list has shown this app, kept after a detach so a reconnect cannot roll it back. */
  readonly #newest = new Map<string, string>();
  #version = 0;

  constructor(private readonly options: HubOptions) {}

  version = (): number => this.#version;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Starts loading for one daemon. A second attach for the same id replaces the first. */
  attach(daemon: string, ports: DaemonLoadingPorts): DaemonLoader {
    this.detach(daemon);
    const loader = new DaemonLoader({
      mayRead: ports.mayReadList,
      read: ports.readList,
      verify: async body => this.#current(daemon, await this.options.verify(daemon, body)),
      resolve: (list: VerifiedPluginList) => resolveList(list, { ...this.options.resolver, fetchHalf: ports.readHalf }),
      running: ports.running,
    });
    const wall = new DaemonWall(
      daemon,
      ports.port,
      id => {
        const plugin = loader.snapshot.plugins.find(candidate => candidate.entry.id === id);
        return plugin?.resolution.kind === 'fetched' ? ports.compiled?.(plugin.entry) : undefined;
      },
      id => {
        const resolution = loader.snapshot.plugins.find(candidate => candidate.entry.id === id)?.resolution;
        return resolution?.kind === 'update-app' ? resolution.why : undefined;
      },
    );
    // A list that moved on ends what its old frames were admitted for, at once, not when React gets to unmount them.
    const stopLoader = loader.subscribe(() => {
      wall.revalidate();
      this.#changed();
    });
    const stopEvent = ports.onListChanged(() => void loader.refresh());
    this.#attached.set(daemon, {
      loader,
      wall,
      stop: () => {
        stopLoader();
        stopEvent();
        loader.dispose();
      },
    });
    return loader;
  }

  /** The daemon's connection went (unpaired, replaced): its loader stops and its fetched halves stop running. */
  detach(daemon: string): void {
    const held = this.#attached.get(daemon);
    if (held === undefined) return;
    this.#attached.delete(daemon);
    held.stop();
    this.#changed();
  }

  loaderOf(daemon: string): DaemonLoader | undefined {
    return this.#attached.get(daemon)?.loader;
  }

  /** The wall frames of `daemon` are opened from; `undefined` before the daemon connects. */
  wallOf(daemon: string): DaemonWall | undefined {
    return this.#attached.get(daemon)?.wall;
  }

  plugins(daemon: string): readonly LoadedPlugin[] {
    return this.#attached.get(daemon)?.loader.snapshot.plugins ?? NO_PLUGINS;
  }

  /** The entry of one plugin on `daemon`, whatever became of it. */
  entry(daemon: string, id: string): PluginListEntry | undefined {
    return this.plugins(daemon).find(plugin => plugin.entry.id === id)?.entry;
  }

  /** Whether a fetched half's panel may fill `slot` (`slotOpenToFetched`). */
  slotOpen = (slot: string): boolean => slotOpenToFetched(slot, this.options.resolver.shipped);

  /**
   * A list older than the newest this daemon has shown is a replay of a list the daemon has since replaced (one that still
   * verifies, as it was once signed), so it is refused: signing time only moves forward, per daemon. The same instant
   * again is the same list read twice.
   */
  #current(daemon: string, verdict: ListVerdict): ListVerdict {
    if (!verdict.ok) return verdict;
    const seen = this.#newest.get(daemon);
    const signed = verdict.list.signedAt;
    if (seen !== undefined && Date.parse(signed) < Date.parse(seen))
      return { ok: false, why: 'the plugin list is older than one this daemon already showed this app' };
    this.#newest.set(daemon, signed);
    return verdict;
  }

  #changed(): void {
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }
}
