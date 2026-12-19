/**
 * THE DEVICE'S LINK MODE: always automatic. The detector's verdict is the mode; there is no switch to force it either way.
 *
 * The store takes its round trips from the carrier sessions, its drops from the drop log and its hints from the browser,
 * and it reads a clock it is given. It keeps nothing in browser storage: an old stored switch (`fy-link-mode-v1`) is simply
 * never read.
 */

import type { LinkMode, LinkModePort } from '../../../contract/index.ts';
import type { CarrierDrop } from '../../lib/carrier-drops.ts';
import {
  INITIAL_LINK_STATE,
  type LinkHints,
  type LinkReason,
  type LinkState,
  median,
  outagesOf,
  readLink,
  RTT_STALE_MS,
} from './detector.ts';

/** The drop log as the store reads it. */
interface LinkDropSource {
  readonly snapshot: () => readonly CarrierDrop[];
  readonly subscribe: (listener: () => void) => () => void;
}

export interface LinkModeStoreDependencies {
  readonly now: () => number;
  readonly drops: LinkDropSource;
  /** The browser's own hints; none where it has none. */
  readonly hints?: () => LinkHints;
}

/** The slice of a browser the hints read. */
export interface LinkHintGlobals {
  readonly navigator?: {
    readonly connection?: { readonly effectiveType?: unknown; readonly rtt?: unknown; readonly saveData?: unknown };
  };
}

/** `navigator.connection`, read each time it is asked, with every field checked: a browser's word is not trusted shape. */
export const browserLinkHints =
  (globals: LinkHintGlobals = globalThis as unknown as LinkHintGlobals) =>
  (): LinkHints => {
    const connection = globals.navigator?.connection;
    if (connection === undefined || connection === null) return {};
    return {
      ...(typeof connection.effectiveType === 'string' ? { effectiveType: connection.effectiveType } : {}),
      ...(typeof connection.rtt === 'number' ? { rtt: connection.rtt } : {}),
      ...(typeof connection.saveData === 'boolean' ? { saveData: connection.saveData } : {}),
    };
  };

/**
 * The close codes that say THIS device's link failed: the socket was cut with no close frame (1006), or it stopped
 * answering heartbeats (4408). Every other ending is the far side speaking — the machine left the relay (4404, which the
 * relay sends to every session when the machine's own connection to it blips or the machine restarts), a server going
 * away or restarting (1001, 1012), a normal close (1000), a full relay (4429) — and says nothing about this device's link.
 */
const LINK_FAILURE_CODES: ReadonlySet<number> = new Set([1006, 4408]);

/**
 * The drops that count: a link failure (above), while the page was in the foreground. A drop with `hidden: true` happened
 * while the page was in the background: the OS froze or killed it, which says nothing about the link either.
 */
export const countedDrops = (drops: readonly CarrierDrop[]): readonly number[] =>
  drops.filter(drop => !drop.hidden && LINK_FAILURE_CODES.has(drop.code)).map(drop => drop.at);

export class LinkModeStore implements LinkModePort {
  readonly #listeners = new Set<() => void>();
  #state: LinkState = INITIAL_LINK_STATE;
  #mode: LinkMode;
  #outages = 0;
  #latestOutage: number | undefined;

  constructor(private readonly deps: LinkModeStoreDependencies) {
    this.#state = this.#read();
    this.#mode = this.#decide();
    // What the log held when the page opened is history, not news: only an outage after this counts as a new one.
    this.#latestOutage = this.#newestOutage();
    // A new drop is a reading of its own: two outages in five minutes turn the mode on though no ping has come back.
    deps.drops.subscribe(() => this.#update(this.#read()));
  }

  linkMode = (): LinkMode => this.#mode;

  /** Why the mode is on (what was measured when it turned on); `undefined` while it is off. */
  reason = (): LinkReason | undefined => this.#state.reason;

  /**
   * How many NEW outages this page has seen since it opened (drops folded into one outage count once). It only grows, so
   * a surface that was told to be quiet at one number comes back when it is higher.
   */
  outages = (): number => this.#outages;

  /** The median of the round trips still fresh now (the detector's own measure), or `undefined` where none is. */
  medianRttMs = (): number | undefined => {
    const now = this.deps.now();
    return median(
      this.#state.rtts.filter(sample => sample.at <= now && now - sample.at <= RTT_STALE_MS).map(s => s.ms),
    );
  };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** One ping came back after `ms`: the round trip of the carrier this browser holds. */
  rtt = (ms: number): void => {
    this.#update(this.#read(ms));
  };

  #read(rttMs?: number): LinkState {
    return readLink(this.#state, {
      now: this.deps.now(),
      ...(rttMs === undefined ? {} : { rttMs }),
      dropsAt: countedDrops(this.deps.drops.snapshot()),
      hints: this.deps.hints?.() ?? {},
    });
  }

  #newestOutage(): number | undefined {
    return outagesOf(countedDrops(this.deps.drops.snapshot())).at(-1);
  }

  #update(next: LinkState): void {
    this.#state = next;
    const mode = this.#decide();
    const newest = this.#newestOutage();
    const fresh = newest !== undefined && (this.#latestOutage === undefined || newest > this.#latestOutage);
    this.#latestOutage = newest ?? this.#latestOutage;
    if (fresh) this.#outages += 1;
    if (mode === this.#mode && !fresh) return;
    this.#mode = mode;
    for (const listener of [...this.#listeners]) listener();
  }

  #decide(): LinkMode {
    return this.#state.saver ? 'saver' : 'normal';
  }
}
