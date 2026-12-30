/**
 * ASKING CHROME TO CLOSE ITSELF, before anything is signalled to it. A browser that is signalled to end writes only part of what it
 * holds (a cookie younger than its own periodic write is lost), while one asked to close writes all of it and ends by itself. The ask
 * is bounded: a Chrome that does not answer is left to the daemon, which ends it as it always has (a signal, then a harder one).
 *
 * The worker's two ports are named here so the ask is a plain function of them: `send` puts the request to Chrome, `onGone` calls
 * back once the connection to Chrome is over (Chrome ended), and `after` is a timer that returns its own cancel.
 */
export interface ChromeToClose {
  /** Whether the connection to Chrome is still up: a Chrome that already ended sent its end before anyone listened, and has nothing to be asked. */
  readonly isConnected: () => boolean;
  /** Puts `Browser.close` to Chrome. Its own answer is not waited for: a Chrome that ends cannot always answer. */
  readonly send: () => Promise<unknown>;
  /** Calls `done` once, when the connection to Chrome is over; returns the way to stop listening. */
  readonly onGone: (done: () => void) => () => void;
}

/** How long Chrome is given to end after it was asked; inside the one bound the daemon already gives a browser's close. */
export const ASK_CHROME_TO_CLOSE_MS = 1_500;

/** `gone`: Chrome ended by itself. `unanswered`: the bound ran out first (or the ask could not be sent); nothing is thrown either way. */
export async function askChromeToClose(
  chrome: ChromeToClose,
  after: (ms: number, run: () => void) => () => void,
  boundMs: number = ASK_CHROME_TO_CLOSE_MS,
): Promise<'gone' | 'unanswered'> {
  if (!chrome.isConnected()) return 'gone';
  let stopListening = (): void => undefined;
  let cancel = (): void => undefined;
  try {
    return await new Promise<'gone' | 'unanswered'>(resolve => {
      stopListening = chrome.onGone(() => resolve('gone'));
      cancel = after(boundMs, () => resolve('unanswered'));
      try {
        void chrome.send().catch(() => undefined);
      } catch {
        // A connection that is already over has nothing to be asked: the bound or the end answers.
      }
    });
  } finally {
    stopListening();
    cancel();
  }
}
