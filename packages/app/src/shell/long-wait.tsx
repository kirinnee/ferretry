import { useEffect, useState } from 'react';
import { Button } from '../ui/primitives.tsx';

/**
 * A PAGE'S LOADER IS NEVER THE LAST WORD. A view's code may never come: a file no one answers, a stylesheet whose load is never
 * told, a draw React does not take up again. None of these fails, so no error is ever drawn, and the person would look at
 * "Loading Conversation…" for ever. After {@link LONG_WAIT_MS} this says so in one sentence and offers the one thing that helps.
 *
 * THE WAY ON IS A RELOAD, NOT A SECOND IMPORT: a browser answers a second `import()` of the same file with the first one's promise,
 * so asking again inside the page would wait for the same nothing. Unsent words are kept: they are written on `pagehide`.
 * The view is still being waited for: if it comes after all, it takes this sentence's place.
 */

/** How long a page may wait before it says so. */
export const LONG_WAIT_MS = 10_000;

/** What the page can say about a wait that does not end. File names of this app only: no address, no machine, no ferret. */
export interface LongWaitFacts {
  readonly waitingFor: string;
  readonly online: boolean;
  readonly visible: boolean;
  /** Whether the installed app (its service worker) answers this page's files. */
  readonly installed: boolean;
  /** Stylesheets that were asked for and are not here: a view's code waits for its own. */
  readonly stylesheetsMissing: readonly string[];
}

export const longWaitFacts = (waitingFor: string, page: Document, device: Navigator): LongWaitFacts => ({
  waitingFor,
  online: device.onLine,
  visible: page.visibilityState !== 'hidden',
  installed: (device.serviceWorker?.controller ?? null) !== null,
  stylesheetsMissing: [...page.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
    .filter(link => link.sheet === null)
    .map(link => (link.getAttribute('href') ?? '').split(/[?#]/u)[0]?.split('/').at(-1) ?? ''),
});

export interface LongWaitProps {
  /** What is being waited for, as the loader says it. */
  readonly label: string;
  readonly afterMs?: number;
  readonly reload?: () => void;
}

/** The sentence and the button under a page loader, once the wait is long. Its place under the words is held by no one: nothing moves. */
export function LongWait({ label, afterMs = LONG_WAIT_MS, reload = () => window.location.reload() }: LongWaitProps) {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      // As text, so the line still says the file names after it was copied out of the console.
      const facts = JSON.stringify(longWaitFacts(label, document, navigator));
      console.warn(`ferretry: a page is still waiting after ${afterMs} ms: ${facts}`);
      setLong(true);
    }, afterMs);
    return () => clearTimeout(timer);
  }, [afterMs, label]);
  if (!long) return null;
  return (
    <span className="fy-loading__long" data-long-wait="">
      <span>This is taking longer than usual.</span>
      <Button onClick={reload}>Try again</Button>
    </span>
  );
}
