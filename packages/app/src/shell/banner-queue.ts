import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { localKey } from '../storage/names.ts';

/**
 * THE ONE ARBITER FOR BANNERS, and for first-run setup holding the page.
 *
 * A machine can have several things to say at once: it is locked, this device has no passkey, a new device was paired,
 * notifications are off, the machine has no name, the daemon is behind. Said together they bury the page (the owner:
 * "this is just WAY too much"). So every banner asks THIS queue for its turn and draws only when it has it: at most ONE
 * banner shows per machine, the most important first, and the rest wait and take their turn when the one in front is
 * handled or dismissed. No banner knows about another; each says only what it wants and how important it is.
 *
 * THE ORDER IS ONE FACT, written once here ({@link BANNER_ORDER}): what stops the machine working, then who may reach it
 * (security), then comforts. A new banner takes its place in this list, never a rank of its own.
 *
 * SETUP HOLDS THE PAGE. While first-run setup is open on a machine, the setup rail claims a hold (`useSetupHold`): the
 * machine's home then draws only the panel that holds it, and every banner waits. The hold is the rail's own mount, so it
 * lasts exactly as long as the rail is on screen and nothing has to be un-held by hand.
 * One line passes it: with an overlay over that home the rail is not on screen, so the passkey line (`passkey-bar.tsx`) does not wait.
 */

/** What a banner is, most important first. */
export const BANNER_ORDER = [
  /**
   * This machine is locked until the person confirms it is them: nothing else on it works. Drawn ONLY for a device whose
   * unlock is on — the machine answers `unlock_required` to nobody else (owner ruling 2026-12-17: a phone has none) — so
   * a part of a page that wants one confirmation is NOT this banner; it is `confirm`.
   */
  'unlock',
  /** The relay has no place left for what this page needs, so nothing new arrives on it. */
  'crowded',
  /** Part of this page wants the person to confirm it is them; the rest works. */
  'confirm',
  /** This device holds no passkey for this machine. */
  'passkey',
  /** A device was paired that this one has not seen. */
  'new-device',
  /** This device's link is slow, so the app is saving data (a fact of the device, not of one machine). */
  'slow-link',
  /** No device is signed up to be notified. */
  'notifications',
  /** The machine still goes by its host name. */
  'name',
  /** The daemon is behind the newest release. */
  'update',
] as const;

export type BannerId = (typeof BANNER_ORDER)[number];

/**
 * THE SCOPE OF A BANNER THAT IS ABOUT THIS DEVICE, not one machine (the slow link). It takes its turn against every
 * machine's banners: it is in the way of whichever machine's page is open, and while one waits the other ones do too.
 */
export const DEVICE_BANNER_SCOPE = 'this-device';

interface Claim {
  readonly daemon: string;
  readonly id: BannerId;
}

interface Hold {
  readonly daemon: string;
  /** `<plugin>.<panel>` of the panel that holds the page. */
  readonly panel: string;
}

/** What a dismissal is remembered in; storage that throws means nothing is remembered. */
export interface BannerStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const browserBannerStorage = (): BannerStorage | undefined => {
  try {
    const candidate = (globalThis as { localStorage?: BannerStorage }).localStorage;
    return candidate !== undefined && typeof candidate.getItem === 'function' ? candidate : undefined;
  } catch {
    return undefined;
  }
};

const dismissalKey = (daemon: string): string => localKey('app', 'banners-dismissed', daemon);

/** The queue as plain state, so a test can hold its own. */
export class BannerQueue {
  private readonly claims = new Map<symbol, Claim>();
  private readonly holds = new Map<symbol, Hold>();
  private readonly listeners = new Set<() => void>();
  /** Dismissed in this page's life, so a banner goes even where nothing can be stored. */
  private readonly dismissedNow = new Set<string>();
  private revision = 0;

  constructor(private readonly storage: () => BannerStorage | undefined = browserBannerStorage) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  version = (): number => this.revision;

  private changed(): void {
    this.revision += 1;
    for (const listener of [...this.listeners]) listener();
  }

  /** Says a banner wants to be drawn; answers how to take the want back. */
  claim(daemon: string, id: BannerId): () => void {
    const token = Symbol(id);
    this.claims.set(token, { daemon, id });
    this.changed();
    return () => {
      if (this.claims.delete(token)) this.changed();
    };
  }

  /** Says a panel holds the page for setup; answers how to let go. */
  hold(daemon: string, panel: string): () => void {
    const token = Symbol(panel);
    this.holds.set(token, { daemon, panel });
    this.changed();
    return () => {
      if (this.holds.delete(token)) this.changed();
    };
  }

  /** The panel (`<plugin>.<panel>`) holding this machine's page for setup, if any. */
  holder(daemon: string | undefined): string | undefined {
    for (const hold of this.holds.values())
      if (hold.daemon === daemon || daemon === DEVICE_BANNER_SCOPE) return hold.panel;
    return undefined;
  }

  /** The banner whose turn it is on this machine: none while setup holds the page, else the first in {@link BANNER_ORDER}. */
  current(daemon: string | undefined, asking?: BannerId): BannerId | undefined {
    if (daemon === undefined || this.holder(daemon) !== undefined) return undefined;
    // `asking` is a banner on its first draw, whose claim is made by its effect, after this answer is used.
    let best: BannerId | undefined = asking;
    for (const claim of this.claims.values()) {
      // A device banner is in front of every machine's page, and asks against all of them.
      if (claim.daemon !== daemon && claim.daemon !== DEVICE_BANNER_SCOPE && daemon !== DEVICE_BANNER_SCOPE) continue;
      if (best === undefined || BANNER_ORDER.indexOf(claim.id) < BANNER_ORDER.indexOf(best)) best = claim.id;
    }
    return best;
  }

  private remembered(daemon: string, id: BannerId): boolean {
    try {
      const raw = this.storage()?.getItem(dismissalKey(daemon));
      const parsed: unknown = raw === null || raw === undefined ? [] : JSON.parse(raw);
      return Array.isArray(parsed) && parsed.includes(id);
    } catch {
      return false;
    }
  }

  dismiss(daemon: string, id: BannerId): void {
    try {
      const raw = this.storage()?.getItem(dismissalKey(daemon));
      const parsed: unknown = raw === null || raw === undefined ? [] : JSON.parse(raw);
      const known = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
      this.storage()?.setItem(dismissalKey(daemon), JSON.stringify([...new Set([...known, id])]));
    } catch {
      /* a refused store: the dismissal lasts until the page is left */
    }
    this.dismissedNow.add(`${daemon}\u0000${id}`);
    this.changed();
  }

  /**
   * Forgets a dismissal: what it was about is over, so the next time it comes back it is a new thing to say.
   * (The slow link: dismissed while slow, it stays gone until the link has been fine and slow again.)
   */
  restore(daemon: string, id: BannerId): void {
    if (!this.isDismissed(daemon, id)) return;
    try {
      const raw = this.storage()?.getItem(dismissalKey(daemon));
      const parsed: unknown = raw === null || raw === undefined ? [] : JSON.parse(raw);
      const known = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
      this.storage()?.setItem(dismissalKey(daemon), JSON.stringify(known.filter(item => item !== id)));
    } catch {
      /* a refused store: only this page's own memory is cleared */
    }
    this.dismissedNow.delete(`${daemon}\u0000${id}`);
    this.changed();
  }

  isDismissed(daemon: string, id: BannerId): boolean {
    return this.dismissedNow.has(`${daemon}\u0000${id}`) || this.remembered(daemon, id);
  }
}

const shared = new BannerQueue();
const BannerQueueContext = createContext<BannerQueue>(shared);

/** Gives a subtree its own queue (a test, or a second app in one page). */
export const BannerQueueProvider = BannerQueueContext.Provider;

/**
 * A banner's turn. Say whether it WANTS to be drawn (it has something to say, and was not dismissed); it is drawn only when
 * `turn` is true. `dismiss` forgets it on this device, so the next banner takes its place; `restore` takes the dismissal back
 * (for a banner whose reason has ended, so a new reason shows it again).
 *
 * `dismissed` is whether the person put this banner away on this device. A LINE on a computer's first page (`useBanner(daemon,
 * id, false)`) claims no turn, so it never holds a banner back, but it reads `dismissed` and calls `dismiss`: a dismissal made in
 * either place counts in both.
 *
 * Call it before any early return, and draw nothing when `turn` is false.
 */
export function useBanner(
  daemon: string | undefined,
  id: BannerId,
  wanted: boolean,
): {
  readonly turn: boolean;
  readonly dismissed: boolean;
  readonly dismiss: () => void;
  readonly restore: () => void;
} {
  const queue = useContext(BannerQueueContext);
  useSyncExternalStore(queue.subscribe, queue.version, queue.version);
  const dismissed = daemon !== undefined && queue.isDismissed(daemon, id);
  const wants = wanted && daemon !== undefined && !dismissed;
  useEffect(() => {
    if (!wants || daemon === undefined) return undefined;
    return queue.claim(daemon, id);
  }, [queue, daemon, id, wants]);
  const dismiss = useCallback(() => {
    if (daemon !== undefined) queue.dismiss(daemon, id);
  }, [queue, daemon, id]);
  const restore = useCallback(() => {
    if (daemon !== undefined) queue.restore(daemon, id);
  }, [queue, daemon, id]);
  return { turn: wants && queue.current(daemon, id) === id, dismissed, dismiss, restore };
}

/**
 * The banner whose turn it is on this machine (none while setup holds the page), without asking for a turn: a LINE on the computer's first
 * page that says what a banner says (the passkey) reads it to give way to the banner, never to say it twice.
 */
export function useCurrentBanner(daemon: string | undefined): BannerId | undefined {
  const queue = useContext(BannerQueueContext);
  useSyncExternalStore(queue.subscribe, queue.version, queue.version);
  return queue.current(daemon);
}

/** The panel (`<plugin>.<panel>`) holding this machine's page for setup, if any; the machine's home draws only that one. */
export function useSetupHolder(daemon: string | undefined): string | undefined {
  const queue = useContext(BannerQueueContext);
  useSyncExternalStore(queue.subscribe, queue.version, queue.version);
  return queue.holder(daemon);
}

/**
 * The setup rail's claim: while `active`, this machine's page shows only the rail (`panel` is its `<plugin>.<panel>`).
 * Claimed before the first paint (a layout effect), so a page that remembers it is mid-setup never flashes the rest.
 */
export function useSetupHold(daemon: string | undefined, panel: string, active: boolean): void {
  const queue = useContext(BannerQueueContext);
  useLayoutEffect(() => {
    if (!active || daemon === undefined) return undefined;
    return queue.hold(daemon, panel);
  }, [queue, daemon, panel, active]);
}
