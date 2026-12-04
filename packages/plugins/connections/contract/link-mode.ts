/**
 * THE LINK MODE: whether this device is on a slow, lossy link and the app should save data (text first, voice on the
 * phone). A plugin that draws something heavy reads it here and nowhere else.
 *
 * READ-ONLY. A reader can ask and can listen; only Connections decides. The decision is the person's own device
 * setting (Auto, Always on, Off) over a signal Connections measures from its own carriers, and it never leaves this
 * browser.
 *
 * THE ONE CROSS-PLUGIN READ PATH for this device-level fact. A device has one link, not one per machine, so it is not a
 * per-daemon app hook and not a daemon port; another plugin's app half imports `linkModePort` from this contract and
 * reads it, and NOTHING ELSE: it never calls `publishLinkMode`, which is Connections' app half's alone.
 *
 * One mode per document: the app half publishes its store when the document's connect parts are built. Until it does (and
 * in a build or a suite with no Connections app half) a reader hears `'normal'` and no change, which is today's
 * behaviour. Ask for the port each time it is read rather than keeping the first one.
 */

/** `saver` is the high performance mode: the link is slow, so heavy content waits for a tap. */
export type LinkMode = 'normal' | 'saver';

/** What a plugin reads: the mode now, and a call when it changes. */
export interface LinkModePort {
  /** The mode now. */
  linkMode(): LinkMode;
  /** Calls `listener` when the mode changes; the returned function stops it. */
  subscribe(listener: () => void): () => void;
}

/** The port a document has before Connections publishes one: always normal, never changes. */
const NORMAL: LinkModePort = Object.freeze({
  linkMode: (): LinkMode => 'normal',
  subscribe: (): (() => void) => () => undefined,
});

let published: LinkModePort = NORMAL;

/** The document's link mode port. Always a port: a reader never has to ask whether Connections is there. */
export const linkModePort = (): LinkModePort => published;

/** Connections' app half publishes its store. The returned function withdraws it (a document being torn down). */
export function publishLinkMode(port: LinkModePort): () => void {
  published = port;
  return () => {
    if (published === port) published = NORMAL;
  };
}
