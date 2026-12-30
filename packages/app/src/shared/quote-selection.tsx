/**
 * QUOTE, ON EVERY SURFACE (Kirin, 27 December 2026: "quote in composer should be allowed EVERYWHERE"). Mark words on a surface
 * and one small button stands at them; a press puts them, under the reference of the thing they were marked in (`^A12`, `#T12`,
 * `&F12`), into the message box in front of the reader. With no box in reach the button says "Quote to <name>" where the thing has a ferret
 * of its own that is still there (the chat the page was opened from, else the lead of a task or the ferret of a topic), and puts the words behind
 * what that ferret's message box holds; else "Copy quote", which copies the same text. Nothing is ever sent.
 *
 * ONE WAY FOR ALL. A surface says only WHAT it shows (`useQuoteSource` on its own element, or `<QuoteSource>` around a part); the
 * frame mounts the one `<QuoteSelection />` that listens, places the button and delivers. A surface inside a surface (a topic's page in
 * an agenda item) wins for the words marked wholly in it, and marked words that leave every surface offer nothing: a quote never names a
 * thing its words are not from.
 *
 * WHAT A SURFACE SAYS IS KEPT BESIDE THE ELEMENT, NOT ON IT: no attribute is read, so words drawn from somebody else's text can
 * never pretend to be another thing.
 */

import { MessageSquareQuote } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  composerQuoteTarget,
  quoteBoxInFront,
  type QuoteFrom,
  quoteSelectionIntoComposer,
  sourcedQuote,
} from '../compose/quote.ts';
import { browserClipboardWriter, type ClipboardWriter } from '../ui/copy-button.tsx';
import { pageLines } from '../ui/page-line-store.ts';
import { Button } from '../ui/primitives.tsx';
import { AtMarkedWords, type MarkedPlace } from './at-marked-words.tsx';
import { ownMarks } from './own-marks.ts';

/** The ferret a thing has of its own, where the words go when no box is in front. Said by the surface from the machine's own data, never from the page's words. */
export interface QuoteTo {
  readonly ferret: string;
  /** The ferret's own name, as the machine lists it. */
  readonly name: string;
  /** Puts words behind what the ferret's message box holds (Conversation's `keep-words`); never sends. */
  readonly keep: (words: string) => void;
}

/** What Conversation's `keep-words` hook gives. */
export interface QuoteKeeper {
  readonly keep: (ferret: string, words: string) => void;
}

/** A ferret a quote could go to: its id, and the name the machine lists it by (`undefined`: not listed, so gone or archived and with no message box). */
export interface QuoteCandidate {
  readonly id: string;
  readonly name: string | undefined;
}

/**
 * The ferret a quote goes to, from the ferrets a thing may have, MOST WANTED FIRST (the chat the page was opened from, then the thing's own
 * ferret): the first that the machine lists with a name. `undefined` when none is, or without the hook (Conversation is not there): the quote
 * is then copied. The name is the machine's own, never read out of a page.
 */
export const quoteToFirst = (
  candidates: readonly (QuoteCandidate | undefined)[],
  keeper: QuoteKeeper | undefined,
): QuoteTo | undefined => {
  if (keeper === undefined) return undefined;
  for (const candidate of candidates) {
    const { id, name } = candidate ?? { id: '', name: undefined };
    if (id !== '' && name !== undefined && name.trim() !== '')
      return { ferret: id, name, keep: words => keeper.keep(id, words) };
  }
  return undefined;
};

/** What a surface shows, for a quote from it. */
export interface QuoteSourceOf extends QuoteFrom {
  /** The ferret of the thing itself: the quote goes to its message box when none is in front. Absent: the quote is copied. */
  readonly to?: QuoteTo | undefined;
  /** The machine the thing is on: its reference means nothing on another one. */
  readonly daemon: string;
  /** Where IN the thing the marked words are (a file's lines): asked with the marks, and its answer stands in place of `token` and `note`. */
  readonly at?: ((marked: Range) => QuoteFrom) | undefined;
}

const sources = new WeakMap<Element, { readonly current: QuoteSourceOf | undefined }>();

/** Told when the ferret a surface quotes to changes (its name arrives after the page is drawn): the button on screen is read again. */
const movedListeners = new Set<(ferret: string | undefined, name: string | undefined) => void>();

/** Says what the element this ref is put on shows. `undefined` (a thing still being read) offers no quote from it. */
export function useQuoteSource(
  source: QuoteSourceOf | undefined,
): (element: Element | null) => (() => void) | undefined {
  const latest = useRef(source);
  latest.current = source;
  const ferret = source?.to?.ferret;
  const name = source?.to?.name;
  useEffect(() => {
    for (const listener of movedListeners) listener(ferret, name);
  }, [ferret, name]);
  return useCallback((element: Element | null) => {
    if (element === null) return undefined;
    sources.set(element, latest);
    return () => void sources.delete(element);
  }, []);
}

/** The same, for a part whose own element belongs to somebody else: a box that draws nothing and changes no layout. */
export function QuoteSource({ children, ...source }: QuoteSourceOf & { readonly children: ReactNode }) {
  return (
    <div className="contents" data-quote-source="" ref={useQuoteSource(source)}>
      {children}
    </div>
  );
}

const elementOf = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);

/**
 * The last node that has a marked word in it. A triple click marks a paragraph and ENDS at the start of the next one, which may
 * already be another thing's; an end that covers no words is not where the words are.
 */
const lastMarkedNode = (range: Range): Node => {
  if (range.endOffset > 0 || range.endContainer === range.startContainer) return range.endContainer;
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  walker.currentNode = range.endContainer;
  return walker.previousNode() ?? range.endContainer;
};

/** The innermost surface that holds all the marked words. */
const sourceOf = (range: Range): QuoteSourceOf | undefined => {
  const last = lastMarkedNode(range);
  for (let element = elementOf(range.startContainer); element !== null; element = element.parentElement) {
    const source = sources.get(element)?.current;
    if (source !== undefined && element.contains(last)) return source;
  }
  return undefined;
};

/** Where marked words belong to a person who is typing: they are not a surface's words. */
const TYPED_IN = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

interface Marked {
  readonly text: string;
  readonly source: QuoteSourceOf;
  readonly range: MarkedPlace;
  /** Takes the marks away once the words are quoted. */
  readonly clear: () => void;
}

const readMarked = (): Marked | undefined => {
  const selection = window.getSelection();
  // Several marked parts (Firefox, with Ctrl) may be of several things: no one reference is true for all of them.
  if (selection === null || selection.rangeCount !== 1 || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0);
  if (elementOf(range.startContainer)?.closest(TYPED_IN) != null) return undefined;
  const source = sourceOf(range);
  if (source === undefined) return undefined;
  const text = selection.toString();
  if (sourcedQuote(text) === '') return undefined;
  const { daemon, token, note, at, to } = source;
  return {
    text,
    source: { daemon, ...(to === undefined ? {} : { to }), ...(at?.(range) ?? { token, note }) },
    range: range.cloneRange(),
    clear: () => selection.removeAllRanges(),
  };
};

/** What a surface with marks of its own has marked (`own-marks.ts`). */
const readOwn = (): Marked | undefined => {
  const own = ownMarks.read();
  if (own === undefined || sourcedQuote(own.text) === '') return undefined;
  return { text: own.text, source: own.source, range: own.place, clear: own.clear };
};

/** Whether the reader can see that the words arrived: the box has the focus and nothing lies over it. */
const boxIsSeen = (): boolean => {
  const box = document.activeElement;
  if (box === null || !box.matches(TYPED_IN)) return false;
  const { left, top, width, height } = box.getBoundingClientRect();
  if (width === 0 || height === 0) return false;
  const over = document.elementFromPoint(left + width / 2, top + height / 2);
  return over !== null && (box.contains(over) || over.contains(box));
};

/**
 * Puts a quote into the message box in front, or copies it where no box is, and says on the page what became of it when the reader cannot see it.
 * For a surface whose words cannot be marked at all (a web page, which is a picture here) this is the whole press.
 */
export const deliverQuote = (
  text: string,
  source: QuoteSourceOf,
  {
    write = browserClipboardWriter(),
    files = [],
  }: {
    readonly write?: ClipboardWriter;
    /** Pictures that go into the box beside the words. A box that takes none, and a copy, leave them out. */
    readonly files?: readonly File[];
  } = {},
): void => {
  const about = { daemon: source.daemon, act: 'quote' };
  const box = quoteBoxInFront(source.daemon);
  if (box !== null) {
    quoteSelectionIntoComposer(text, box, source);
    if (files.length > 0) composerQuoteTarget(box)?.addFiles?.(files);
    requestAnimationFrame(() => {
      if (boxIsSeen()) pageLines.drop(about);
      else
        pageLines.say(
          { ...about, ferret: box.ferretId },
          { kind: 'answer', says: ': the quote is in the message box.' },
        );
    });
    return;
  }
  if (source.to !== undefined) {
    const { ferret, name, keep } = source.to;
    keep(sourcedQuote(text, source));
    // The ferret's name is the way to its chat; the line stays until it is dismissed or another quote takes its place.
    pageLines.say(
      { ...about, ferret },
      { kind: 'answer', before: 'The quote is in ', says: "'s message box.", name, stays: true },
    );
    return;
  }
  void write(sourcedQuote(text, source)).then(
    () => pageLines.say(about, { kind: 'answer', says: 'Quote copied. Paste it into a message.' }),
    () => pageLines.say(about, { kind: 'refused', says: 'The browser did not allow the copy.' }),
  );
};

/** The one Quote button of the app. The frame mounts it once. */
export function QuoteSelection({ write = browserClipboardWriter() }: { readonly write?: ClipboardWriter }) {
  const [marked, setMarked] = useState<Marked | undefined>(undefined);
  const layer = useRef<HTMLDivElement>(null);
  /** A press on the button is on its way: a phone clears the marked words at the touch, before the click arrives. */
  const pressing = useRef(false);

  useEffect(() => {
    let dragging = false;
    let waiting: number | undefined;
    const read = (): void => {
      waiting = undefined;
      if (pressing.current) return;
      const next = dragging ? undefined : (readMarked() ?? readOwn());
      setMarked(before => (before === undefined && next === undefined ? before : next));
    };
    const soon = (): void => {
      waiting ??= requestAnimationFrame(read);
    };
    const onDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && layer.current?.contains(event.target) === true) return;
      // A press that slid off the button ends here, and what is marked by now is read again.
      if (pressing.current) soon();
      pressing.current = false;
      // With a mouse the button waits for the end of the drag: it would stand in the way of the words still to be marked.
      dragging = event.pointerType === 'mouse' && event.button === 0;
    };
    const onUp = (): void => {
      if (!dragging) return;
      dragging = false;
      soon();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      ownMarks.dismiss();
      setMarked(undefined);
    };
    const leaveOwn = ownMarks.subscribe(soon);
    const onMoved = (): void => soon();
    movedListeners.add(onMoved);
    document.addEventListener('selectionchange', soon);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      if (waiting !== undefined) cancelAnimationFrame(waiting);
      leaveOwn();
      movedListeners.delete(onMoved);
      document.removeEventListener('selectionchange', soon);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);

  if (marked === undefined) return null;
  const { clear, source, text } = marked;
  const box = quoteBoxInFront(source.daemon);

  const press = (): void => {
    pressing.current = false;
    clear();
    setMarked(undefined);
    // Looked up again at the press: the box may have gone, or come, since the button was drawn.
    deliverQuote(text, source, { write });
  };

  return (
    <AtMarkedWords layer={layer} range={marked.range}>
      <Button
        className="select-none shadow-popover"
        data-quote-button={box !== null ? 'box' : source.to === undefined ? 'copy' : 'ferret'}
        icon={<MessageSquareQuote aria-hidden="true" size={14} />}
        onClick={press}
        // The press must not take the marks away from the words it is about.
        onMouseDown={event => event.preventDefault()}
        onPointerCancel={() => {
          pressing.current = false;
        }}
        onPointerDown={() => {
          pressing.current = true;
        }}
        size="sm"
        type="button"
      >
        {box !== null ? 'Quote' : source.to === undefined ? 'Copy quote' : `Quote to ${shortName(source.to.name)}`}
      </Button>
    </AtMarkedWords>
  );
}

/** The most signs of a ferret's name the button carries; the line the page says has the whole name. */
const NAME_ON_BUTTON = 14;

/** A long name cut with an ellipsis, by whole signs (a pair is never split). */
const shortName = (name: string): string => {
  const signs = [...name];
  return signs.length > NAME_ON_BUTTON
    ? `${signs
        .slice(0, NAME_ON_BUTTON - 1)
        .join('')
        .trimEnd()}…`
    : name;
};
