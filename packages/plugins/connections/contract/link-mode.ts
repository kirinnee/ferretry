/**
 * THE LINK MODE: whether this device is on a slow, lossy link and the app should save data (text first, voice on the
 * phone). A plugin that draws something heavy reads it here and nowhere else.
 *
 * READ-ONLY. A reader can ask and can listen; only Connections decides. The decision is always automatic: a signal
 * Connections measures from its own carriers (there is no switch to force it), and it never leaves this browser.
 *
 * THE ONE CROSS-PLUGIN READ PATH for this device-level fact. A device has one link, not one per machine, so it is not a
 * per-daemon app hook and not a daemon port; another plugin's app half imports `linkModePort` from this contract and
 * reads it, and NOTHING ELSE: it never calls `publishLinkMode`, which is Connections' app half's alone.
 *
 * One mode per document: the app half publishes its store when the document registers its connect parts, and withdraws it
 * when they are torn down. Until it publishes (and in a build or a suite with no Connections app half) a reader hears
 * `'normal'` and no change, which is today's behaviour. The port a reader gets FOLLOWS what is published, so it may be
 * kept and subscribed to at any time, before or after publication.
 */
import type { CarrierKind } from './wire.ts';

/** `saver` is the high performance mode: the link is slow, so heavy content waits for a tap. */
export type LinkMode = 'normal' | 'saver';

/** What a plugin reads: the mode now, and a call when it changes. */
export interface LinkModePort {
  /** The mode now. */
  linkMode(): LinkMode;
  /** The median of the newest carrier round trips in ms, or `undefined` where none is fresh (what the app's link class reads). */
  medianRttMs?(): number | undefined;
  /**
   * The carrier the newest ping or message crossed (direct, WebRTC, tunnel or relay), or `undefined` before one has: of the named machine, or of
   * the whole device when none is named. The way a picture is paced for is the way of the machine its tab belongs to, never another's.
   */
  carrierKind?(daemonId?: string): CarrierKind | undefined;
  /** Calls `listener` when the mode changes; the returned function stops it. */
  subscribe(listener: () => void): () => void;
}

/** The port a document has before Connections publishes one: always normal, never changes. */
const NORMAL: LinkModePort = Object.freeze({
  linkMode: (): LinkMode => 'normal',
  subscribe: (): (() => void) => () => undefined,
});

let published: LinkModePort = NORMAL;
const readers = new Set<() => void>();
/** The one subscription held on the published port while any reader listens; it fans out to {@link readers}. */
let attached: (() => void) | undefined;

const tellReaders = (): void => {
  for (const reader of [...readers]) reader();
};

function attach(): void {
  attached?.();
  attached = undefined;
  if (readers.size > 0) attached = published.subscribe(tellReaders);
}

/**
 * The port every reader holds. It is ONE object for the document's life and follows whatever is published: a reader that
 * subscribed before Connections published (or after it withdrew) is moved onto the current port, and told if the mode it
 * would read changed with the move.
 */
const FOLLOWING: LinkModePort = Object.freeze({
  linkMode: (): LinkMode => published.linkMode(),
  medianRttMs: (): number | undefined => published.medianRttMs?.(),
  carrierKind: (daemonId?: string): CarrierKind | undefined => published.carrierKind?.(daemonId),
  subscribe: (listener: () => void): (() => void) => {
    readers.add(listener);
    if (attached === undefined) attach();
    return () => {
      readers.delete(listener);
      if (readers.size > 0) return;
      attached?.();
      attached = undefined;
    };
  },
});

/** The document's link mode port. Always a port: a reader never has to ask whether Connections is there. */
export const linkModePort = (): LinkModePort => FOLLOWING;

function swap(next: LinkModePort): void {
  const before = published.linkMode();
  published = next;
  attach();
  if (published.linkMode() !== before) tellReaders();
}

/** Connections' app half publishes its store. The returned function withdraws it (a document being torn down). */
export function publishLinkMode(port: LinkModePort): () => void {
  swap(port);
  return () => {
    if (published === port) swap(NORMAL);
  };
}
