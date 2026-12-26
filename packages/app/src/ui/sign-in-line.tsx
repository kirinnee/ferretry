/**
 * THE LINE OF A SIGN-IN THAT HAS A LINK: the words of the step, a real [Open <Tool>] button (after the press [Open again]) and a
 * second real button [Copy link], in the same line. One part for every sign-in that has a link, in the setup and outside it
 * (the button rule, docs/design/button-rule.md): the page that draws it keeps its own frame and its own Next.
 *
 * - The link is the RUNNING sign-in's, always: after Start over the next press uses the new one. A link that has run out
 *   (`expired`: the daemon said so, or its own `expiresAt` passed on the injected clock) is never opened or copied; the press
 *   asks `renew` for a new one first, says "Getting a new link…", and then opens it when the browser still allows it from that
 *   press, else lights the button again with "The link is new. Press Open <Tool>."
 * - While a live link is on the page, [Open <Tool>] IS a link (an `a` with the `href`, `target="_blank"`, `rel="noopener noreferrer"`, drawn
 *   as the Button): no browser, an installed iPhone app included, refuses that. Its press only marks "opened". Only a link that ran out AT the
 *   press takes the other way: the press is stopped, a window is taken synchronously at it (blank) and sent to the new link when it is
 *   there. A window the browser refuses is told apart from one it gave, and says so in one line.
 * - Where the browser refuses to copy (or has no clipboard, as on http) the whole link is shown so it can be selected. A copied
 *   link counts as opened: `onOpened` is told for both.
 * - The link goes to the clipboard and to the window only: never into a log, an error text, a data attribute or a picture.
 */
import { Check, ExternalLink, Link2 } from 'lucide-react';
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { type ClipboardWriter, browserClipboardWriter } from './copy-button.tsx';
import { Button } from './primitives.tsx';

/** A window taken at a press; `go` sends it to the link, `close` gives it back when there is no link after all. */
export interface OpenedWindow {
  readonly go: (url: string) => void;
  readonly close: () => void;
}

/** Takes a window now (a press), sent to `url` at once when given. `null`: the browser refused. */
export type WindowOpener = (url?: string) => OpenedWindow | null;

export const browserWindowOpener: WindowOpener = url => {
  const taken = globalThis.window?.open(url ?? 'about:blank', '_blank') ?? null;
  if (taken === null) return null;
  // The page the link leads to must not reach back into this one.
  try {
    taken.opener = null;
  } catch {
    // A window that cannot be cut loose is still only a window.
  }
  return {
    go: next => {
      taken.location.href = next;
    },
    close: () => taken.close(),
  };
};

export interface SignInLineProps {
  /** "Claude", "ChatGPT", "Codex", "Google": the tool the link signs in to. */
  readonly tool: string;
  /** The words of the step, e.g. "Open Claude and press Authorize." */
  readonly words: ReactNode;
  /** The link of the running sign-in. Absent while it is being prepared: both buttons are busy. */
  readonly url: string | undefined;
  /** The link has run out (the daemon ended the sign-in, or the injected clock passed `expiresAt`). */
  readonly expired?: boolean;
  /** When the daemon ends the sign-in (an instant, ms). Absent: alive until the daemon says it ended. */
  readonly expiresAt?: number;
  /** The injected clock; tests move it. */
  readonly now?: () => number;
  /** Makes a NEW link (a new sign-in over the old one) and answers it, or nothing when it could not. */
  readonly renew: () => Promise<string | undefined>;
  /** The link was opened or copied: the next line may go on. */
  readonly onOpened: () => void;
  /** It was opened once already: the button says "Open again". */
  readonly opened: boolean;
  readonly copy?: ClipboardWriter;
  readonly open?: WindowOpener;
  /** A refused start: the sentence and [Try again] stand in the line. */
  readonly refusal?: string | undefined;
  readonly onRetry?: () => void;
  readonly className?: string;
}

type Working = 'new-link' | undefined;

export function SignInLine({
  tool,
  words,
  url,
  expired = false,
  expiresAt,
  now = Date.now,
  renew,
  onOpened,
  opened,
  copy = browserClipboardWriter(),
  open = browserWindowOpener,
  refusal,
  onRetry,
  className,
}: SignInLineProps) {
  const [working, setWorking] = useState<Working>(undefined);
  const [fresh, setFresh] = useState(false);
  const [copied, setCopied] = useState(false);
  /** The link shown for selecting: only after a copy was refused. */
  const [shown, setShown] = useState<string | undefined>(undefined);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const preparing = url === undefined && refusal === undefined;
  /** Read at the moment of a press, not at the last paint: the clock moves without a render. */
  const ranNow = (): boolean => expired || (expiresAt !== undefined && now() >= expiresAt);
  const ran = ranNow();

  /** The link to use NOW: the one on the page, or a new one when it ran out. Never an old one. */
  const linkNow = async (): Promise<{ readonly link: string | undefined; readonly renewed: boolean }> => {
    if (url !== undefined && !ranNow()) return { link: url, renewed: false };
    setWorking('new-link');
    try {
      return { link: await renew(), renewed: true };
    } finally {
      if (live.current) setWorking(undefined);
    }
  };

  const pressOpen = (event?: MouseEvent<HTMLAnchorElement>): void => {
    setCopied(false);
    setFresh(false);
    if (url !== undefined && !ranNow()) {
      // A live link: the page's own `a` opens it, the press only marks it opened.
      if (event !== undefined) onOpened();
      else if (open(url) !== null) onOpened();
      return;
    }
    // The link ran out at this press: nothing opens the old one.
    event?.preventDefault();
    // The window is taken at this press, before anything is awaited: a browser gives one only to a press.
    const window = open();
    void linkNow().then(({ link }) => {
      if (link === undefined) {
        window?.close();
        return;
      }
      if (window === null) {
        if (live.current) setFresh(true);
        return;
      }
      window.go(link);
      onOpened();
    });
  };

  const pressCopy = (): void => {
    setFresh(false);
    setShown(undefined);
    void linkNow().then(async ({ link }) => {
      if (link === undefined) return;
      try {
        await copy(link);
        if (!live.current) return;
        setCopied(true);
        onOpened();
      } catch {
        if (live.current) setShown(link);
      }
    });
  };

  const news = fresh
    ? 'Your browser did not open it. Use Copy link.'
    : opened && ran
      ? 'This link ran out. A code from it no longer fits: press Open again to get a new link.'
      : '';
  const busy = preparing || working !== undefined;
  const busyLabel = working === 'new-link' ? 'Getting a new link…' : 'Getting the link…';
  return (
    <div className={className} data-sign-in-line={tool}>
      {/* The words on the left and the two buttons on the right in ONE line; on a phone the buttons go under, half the width each. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="m-0 min-w-0 flex-1 basis-56 text-ui leading-base text-fg">{words}</p>
        {/* On a phone the two share one row and show their words only: with an icon each, the pair is wider than the card. */}
        <div className="flex w-full gap-2 sm:w-auto max-sm:[&_.kt-btn__lead]:hidden" data-sign-in-line-buttons="">
          {refusal !== undefined ? (
            <Button type="button" variant="secondary" onClick={onRetry} data-sign-in-try-again="">
              Try again
            </Button>
          ) : (
            <>
              {url !== undefined && !busy && !ran ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="kt-btn min-w-0 flex-1 no-underline sm:flex-none"
                  data-variant={opened ? undefined : 'primary'}
                  onClick={pressOpen}
                  data-sign-in-open=""
                >
                  <span className="kt-btn__lead" aria-hidden="true">
                    <ExternalLink size={16} />
                  </span>
                  {opened ? 'Open again' : `Open ${tool}`}
                </a>
              ) : (
                <Button
                  type="button"
                  variant={opened ? 'secondary' : 'primary'}
                  className="min-w-0 flex-1 sm:flex-none"
                  icon={<ExternalLink size={16} />}
                  busy={busy}
                  busyLabel={busyLabel}
                  onClick={() => pressOpen()}
                  data-sign-in-open=""
                >
                  {opened ? 'Open again' : `Open ${tool}`}
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                className="min-w-0 flex-1 sm:flex-none"
                icon={copied ? <Check size={16} /> : <Link2 size={16} />}
                busy={busy}
                busyLabel={busyLabel}
                onClick={pressCopy}
                data-sign-in-copy-link=""
              >
                {copied ? 'Copied' : 'Copy link'}
              </Button>
            </>
          )}
        </div>
      </div>
      {refusal === undefined ? null : (
        <p role="alert" className="m-0 mt-2 text-ui leading-base text-warn" data-sign-in-refusal="">
          {refusal}
        </p>
      )}
      <p
        role="status"
        className={news === '' ? 'sr-only' : 'm-0 mt-2 text-meta leading-base text-muted'}
        data-sign-in-line-news=""
      >
        {news}
      </p>
      {shown === undefined ? null : (
        <code
          className="mt-2 block select-all break-all rounded-control border border-border bg-surface px-2 py-2 font-mono text-meta leading-base text-fg"
          data-sign-in-link-shown=""
        >
          {shown}
        </code>
      )}
    </div>
  );
}
