/**
 * WHAT A YES LETS THROUGH IS SEEN FIRST, to its last line: the question's own words and every tab that holds what is allowed. One part for the card of a
 * request and for the question's own page, so both hold the same yes for the same reason.
 */
import { boxHasRoom, leadOn, Markdown, onceFirstCounts, ShownWhole, STOOD_STILL } from '@ferretry/app';
import { ReadToEnd } from '@ferretry/app/ui';
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import type { AskFull } from '../../../contract/index.ts';
import type { AskTabText } from '../../lib/ask-view.ts';

/** What stands by the buttons that allow while the whole text is not in hand. */
export const READ_FIRST_WORDS = 'Read to the end first';
const TOO_SOON_WORDS = 'Too soon, not sent. Press again.';
const TOO_SOON_MS = 4_000;
export const TEXT_UNREAD_WORDS = 'The whole text could not be read. Try again.';

/** The labels that give nothing: they never wait, and are drawn calm, never as the first choice. */
export const NO_LABELS: readonly string[] = ['No', 'no', 'Reject'];

/** A tab that only tells more about the question stays folded; every other tab holds what is allowed and stands open, inside the text. */
export const isMoreTab = (tab: AskTabText): boolean => /^more\b/iu.test(tab.name.trim());

/**
 * A tab's text carries its own fence (three back-ticks above and below the command): for the eye only that first and last line go, so the
 * command stands as written. The first line goes only when nothing but the fence and one word of a language stands on it; any other text is shown as it is.
 */
export const unfenced = (body: string): string => {
  const lines = body.split('\n');
  const first = lines[0] ?? '';
  const last = lines[lines.length - 1] ?? '';
  return lines.length >= 2 && /^\s*```[\w+#.-]{0,20}\s*$/u.test(first) && /^\s*```\s*$/u.test(last)
    ? lines.slice(1, -1).join('\n')
    : body;
};

/** What a person must have seen before a yes: the words, then every tab that holds what is allowed (More about this may stay folded). */
const allowedText = (ask: AskFull, tabs: readonly AskTabText[]): string =>
  [ask.why, ...tabs.filter(tab => !isMoreTab(tab)).map(tab => `${tab.name}\n${tab.body}`)].join('\n\n');

/** One question's text, whole, in the app's ONE box that says when its end was in sight. */
function Words({
  ask,
  text,
  tabs,
  onRead,
  onStays,
  onShown,
  page = false,
  box,
}: {
  readonly ask: AskFull;
  readonly text: string;
  readonly tabs: readonly AskTabText[];
  readonly onRead: (isRead: boolean) => void;
  readonly onStays: (stays: boolean) => void;
  readonly onShown: (whole: boolean) => void;
  /** On a page of its own the text stands at its whole height and the page scrolls; everywhere else its box does. */
  readonly page?: boolean;
  readonly box: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div
      // On a page the way to it leaves room for the head and under the last line; a box of its own is shown whole.
      className={`flex min-w-0 flex-col gap-2 ${page ? '[&>[data-read-to-end]]:scroll-mt-32 [&>[data-read-to-end]]:scroll-mb-6' : '[&>[data-read-to-end]]:scroll-my-2'}`}
      data-right-question-text=""
      ref={box}
    >
      {/* One box per text: a new text is a new box, so it is read again. */}
      <ReadToEnd
        key={text}
        label="What you are asked to allow"
        onRead={onRead}
        onStays={onStays}
        page={page}
        staysMs={STOOD_STILL.ms}
        text={text}
      >
        {/* The question's words are Markdown, drawn as the page draws them; only a command and its files stand in plain letters. */}
        <div className={`flex min-w-0 flex-col gap-2 whitespace-normal font-sans ${page ? '' : 'text-ui'}`}>
          {/* Words that are not the daemon's (a title, a reason, a description) can hide an address behind a name: the page looks at what stands there, and a yes waits for its word. */}
          <ShownWhole onShown={onShown} written={ask.why}>
            <Markdown text={ask.why} />
          </ShownWhole>
          {tabs
            .filter(tab => !isMoreTab(tab))
            .map(tab => (
              <section className="min-w-0" data-right-question-tab={tab.name} key={tab.name}>
                <h4 className="m-0 text-cell text-muted">{tab.name}</h4>
                <pre className="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words font-mono text-cell text-fg-soft">
                  {unfenced(tab.body)}
                </pre>
              </section>
            ))}
        </div>
      </ReadToEnd>
      {tabs.filter(isMoreTab).map(tab => (
        <details className="min-w-0" data-right-question-tab={tab.name} key={tab.name}>
          <summary className="cursor-pointer text-cell text-muted">{tab.name}</summary>
          <pre className="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words text-cell text-fg-soft">{tab.body}</pre>
        </details>
      ))}
    </div>
  );
}

/** On a device that may not answer: what the others can choose there, as words and never as buttons. One name alone (Got it) says nothing. */
export function OfferedNames({ names }: { readonly names: readonly string[] }) {
  return names.length < 2 ? null : (
    <div className="min-w-0 text-ui text-muted" data-offered-names="">
      <p className="m-0">The answers there:</p>
      <ul className="m-0 min-w-0 list-disc break-words pl-5">
        {[...new Set(names)].map(name => (
          <li key={name}>{name}</li>
        ))}
      </ul>
    </div>
  );
}

export interface AllowedText {
  /** The end of this very text stood on the screen. */
  readonly seen: boolean;
  /** Its end is in sight and only has to stay there a moment: there is nothing to scroll to. */
  readonly stays: boolean;
  /** A yes may be pressed: the text was read whole AND seen to its end. */
  readonly allowed: boolean;
  readonly words: ReactNode;
  /** Brings the end of the text onto the screen. */
  readonly lead: () => void;
}

/** On the question's own page, at its foot: what the yes waits for, and the way there. It keeps its room, so nothing moves under a finger. */
export function ReadFirstLine({
  done,
  lead,
  again,
  soon = 0,
}: {
  readonly done: boolean;
  readonly lead: () => void;
  /** The whole text could not be read: a press reads it again. */
  readonly again?: (() => void) | undefined;
  /** How many presses came too soon (the button had just come, or moved): the last one is said for a while. */
  readonly soon?: number;
}) {
  const [told, setTold] = useState(0);
  useEffect(() => {
    if (soon === 0) return undefined;
    const timer = setTimeout(() => setTold(soon), TOO_SOON_MS);
    return () => clearTimeout(timer);
  }, [soon]);
  const isSoon = done && soon !== told;
  return (
    <button
      aria-live="polite"
      className="fy-ask-need__below fy-ask-note-line"
      data-note-line={done && !isSoon ? 'in-sight' : ''}
      data-read-first=""
      onClick={again ?? lead}
      type="button"
    >
      {isSoon ? TOO_SOON_WORDS : again === undefined ? READ_FIRST_WORDS : TEXT_UNREAD_WORDS}
    </button>
  );
}

/**
 * The words for a press that came too soon, over a plan's answers: a yes that stood still too short, or came a moment after a press. It keeps its room
 * while empty, so nothing moves under a finger, and says it for a while, as the line of a right question does.
 */
export function TooSoonLine({ soon }: { readonly soon: number }) {
  const [told, setTold] = useState(0);
  useEffect(() => {
    if (soon === 0) return undefined;
    const timer = setTimeout(() => setTold(soon), TOO_SOON_MS);
    return () => clearTimeout(timer);
  }, [soon]);
  return (
    <p
      aria-live="polite"
      className="fy-ask-need__below fy-ask-note-line m-0 min-h-[1.5em]"
      data-plan-too-soon=""
      role="status"
    >
      {soon !== 0 && soon !== told ? TOO_SOON_WORDS : ''}
    </p>
  );
}

/** The text of one question and whether a yes to it may be pressed. A different text is not read, whatever was seen before it. */
export function useAllowedText(
  ask: AskFull | undefined,
  tabs: readonly AskTabText[],
  tabsRead: boolean,
  page = false,
): AllowedText {
  const words = ask === undefined ? '' : allowedText(ask, tabs);
  // The same words asked anew (another version: a yes may reach further now) are another question: what was seen of the one before does not count.
  const text = `${String(ask?.version)}\n${words}`;
  const [readText, setReadText] = useState<string | null>(null);
  /** Whether the page shows every sign of the question's words (a link that hides its address is shown as code instead). */
  const [whole, setWhole] = useState(false);
  const seen = readText === text;
  const ready = ask !== undefined && tabsRead && seen && whole;
  const [stays, setStays] = useState(false);
  /** The same without waiting for a drawing: a press looks first, and what that look said counts for this very press. */
  const staysNow = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const go = useCallback(
    (read: HTMLElement): void => {
      // In a box of its own the keyboard goes with it: the line that was pressed goes away.
      if (!page) read.focus({ preventScroll: true });
      // A box that has room on the screen is shown whole, and stays where it is when it is: nothing moves under the finger then.
      // In one step there: a chat takes the slow last pixels of a smooth way near its end for a reader who came back, and goes to its end again.
      leadOn(read, (side, isTry) => {
        read.scrollIntoView?.({
          block: !page && boxHasRoom(read) ? 'nearest' : side,
          behavior: page && !isTry ? 'smooth' : 'instant',
        });
      });
    },
    [page],
  );
  /** Ends the wait for the first line (`onceFirstCounts`). */
  const waits = useRef<(() => void) | undefined>(undefined);
  const lead = useCallback((): void => {
    const read = box.current?.querySelector<HTMLElement>('[data-read-to-end]') ?? null;
    // The end is in sight and only has to stay there: a press moves nothing, else a quick second one would lead away from it again.
    if (read === null || staysNow.current) return;
    waits.current?.();
    // A quick second press: the first line stands there and does not count yet. The way goes on by itself then, and never back and forth.
    waits.current = onceFirstCounts(read, () => {
      waits.current = undefined;
      // The end may have come in sight by itself meanwhile (a keyboard that closed): then nothing is left to lead to.
      if (!staysNow.current) go(read);
    });
    if (waits.current === undefined) go(read);
  }, [go]);
  // Another question, or the page closed: nothing moves any more.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `text` is the trigger, nothing in the body reads it
  useEffect(() => () => waits.current?.(), [text]);
  return {
    seen,
    stays,
    lead,
    allowed: ready,
    words:
      ask === undefined ? null : (
        <Words
          ask={ask}
          box={box}
          key={String(ask.version)}
          onRead={isRead => setReadText(before => (isRead ? text : before === text ? null : before))}
          onStays={isStaying => {
            staysNow.current = isStaying;
            setStays(isStaying);
          }}
          onShown={setWhole}
          page={page}
          tabs={tabs}
          text={words}
        />
      ),
  };
}
