/**
 * WHAT IS APPROVED IS SHOWN WHOLE, looked at on the page itself. The text goes to the page written so that every sign of it is drawn; this part does
 * not take that for granted. Once the text is drawn it reads the words that stand there, and says "whole" only when
 *  - every sign of the text that is no space stands in them, in its order, and
 *  - no sign of it is one that nobody sees (`everySignSeen`), and
 *  - every link shows the address it leads to, and no picture stands there that nobody named.
 * If not, the whole text stands there as plain code, and that is whole by itself. A yes waits for that word (`onShown`).
 *
 * In doubt the answer is no: a text as code is ugly and complete. The look is one walk over the words drawn, again only when they change.
 */

import { everySignSeen } from '@ferretry/std';
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PENDING_PROSE_ATTRIBUTE } from './pending-prose.ts';

/** The marks at the front of a line that a page draws as a shape: quotes, list marks and numbers, headings. */
const FRONT = /^[ \t]*(?:(?:>|(?:[-*+]|\d{1,9}[.)]|#{1,6})(?=[ \t]|$))[ \t]*)*/u;
/** A line that only draws a rule, or parts a table's head from its rows. */
const SHAPE = /^(?:(?:[-*_][ \t]*){3,}|-+[ \t]*|[ \t|:]*-[ \t|:-]*)$/u;
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/u;
const SPACE = /\s/u;

/**
 * One line outside a code block, by its signs: escapes and names are the sign they stand for. Its marks of Markdown (a bold's, a cell's, a code
 * span's, an address's) are drawn as a shape and are no signs; `whole` keeps them, which is the line as it was written by its author.
 */
const lineSigns = (line: string, whole: boolean): string => {
  const front = FRONT.exec(line)?.[0] ?? '';
  const rest = line.slice(front.length);
  const mark = (signs: string): string => (whole ? signs : '');
  if (SHAPE.test(rest)) return mark(line);
  let out = mark(front);
  for (let at = 0; at < rest.length; ) {
    const sign = rest.charAt(at);
    if (sign === '`') {
      const run = /^`+/u.exec(rest.slice(at))?.[0] ?? sign;
      const from = at + run.length;
      let end = rest.indexOf(run, from);
      while (end >= 0 && (rest[end + run.length] === '`' || rest[end - 1] === '`')) end = rest.indexOf(run, end + 1);
      out += end < 0 ? run : mark(run) + rest.slice(from, end) + mark(run);
      at = end < 0 ? from : end + run.length;
    } else if (sign === '\\' && /[!-/:-@[-`{-~]/u.test(rest.charAt(at + 1))) {
      out += rest.charAt(at + 1);
      at += 2;
    } else if (sign === '<' && rest.indexOf('>', at) > 0) {
      const end = rest.indexOf('>', at);
      out += rest.slice(at + 1, end);
      at = end + 1;
    } else if (rest.startsWith('&lt;', at)) {
      out += '<';
      at += 4;
    } else if (rest.startsWith('&amp;', at)) {
      out += '&';
      at += 5;
    } else if (rest.startsWith('**', at)) {
      out += mark('**');
      at += 2;
    } else {
      out += sign === '|' ? mark(sign) : sign;
      at += 1;
    }
  }
  return out;
};

const linesOf = (written: string, whole: boolean): string => {
  const out: string[] = [];
  let open: string | undefined;
  for (const line of written.split('\n')) {
    const mark = FENCE.exec(line)?.[1];
    if (open !== undefined) {
      const ends = mark !== undefined && mark[0] === open[0] && mark.length >= open.length && line.trim() === mark;
      if (ends) open = undefined;
      if (!ends || whole) out.push(line);
    } else if (mark !== undefined) {
      open = mark;
      if (whole) out.push(line);
    } else out.push(lineSigns(line, whole));
  }
  return out.join('\n');
};

/** Every sign, in its order, that a page must show of a text written for it. */
export const signsOf = (written: string): string => linesOf(written, false);

/** The text by its letters again, for the code that stands there when the page shows less. */
export const plainOf = (written: string): string => linesOf(written, true);

/** Whether `drawn` holds every sign of `signs` that is no space, in its order. */
export const holdsAll = (signs: string, drawn: string): boolean => {
  let from = 0;
  for (const sign of signs) {
    if (SPACE.test(sign)) continue;
    const at = drawn.indexOf(sign, from);
    if (at < 0) return false;
    from = at + sign.length;
  }
  return true;
};

/** What may stay live of the text, by the address on the page. Nothing said: nothing. */
export interface LiveOnPage {
  readonly link?: (address: string) => boolean;
  readonly picture?: (address: string) => boolean;
}

const readable = (address: string): string => {
  try {
    return decodeURI(address);
  } catch {
    return address;
  }
};

const showsItsAddress = (link: Element, live: LiveOnPage): boolean => {
  const address = link.getAttribute('href') ?? '';
  // A place on this very page, and a reference of ours, whose words are signs of the text and read as such.
  if (address.startsWith('#') || link.hasAttribute('data-fy-reference') || live.link?.(address) === true) return true;
  const words = readable((link.textContent ?? '').trim());
  return ['', 'http://', 'mailto:'].some(kind => readable(address) === kind + words);
};

const seen = (element: Element): boolean =>
  element.closest('[hidden]') === null &&
  (typeof element.checkVisibility === 'function' ? element.checkVisibility() : true);

/** What stands around the text and is not of it: a button's words, and the meaning of a term somebody asked for. The word of a term is a button too. */
const TIP = '[data-card-term-tip]';
const ofTheText = (element: Element): boolean =>
  element.closest(TIP) === null && (element.closest('button') === null || element.closest('[data-fy-term]') !== null);

/** Whether the words that stand in `box` are the whole text. */
const standsWhole = (box: Element, signs: string, live: LiveOnPage): boolean => {
  if (everySignSeen(signs) !== signs) return false;
  const all = (what: string): readonly Element[] =>
    [...box.querySelectorAll(what)].filter(each => each.closest(TIP) === null);
  if (!all('a[href]').every(link => showsItsAddress(link, live))) return false;
  if (!all('img').every(each => live.picture?.(each.getAttribute('src') ?? '') === true)) return false;
  const known = new Map<Element, boolean>();
  const walk = box.ownerDocument.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  let drawn = '';
  for (let node = walk.nextNode(); node !== null; node = walk.nextNode()) {
    const over = node.parentElement;
    if (over === null) continue;
    if (!known.has(over)) known.set(over, ofTheText(over) && seen(over));
    if (known.get(over) === true) drawn += node.nodeValue ?? '';
  }
  return holdsAll(signs, drawn);
};

const NOTHING: LiveOnPage = {};

/**
 * The text drawn (`children`) with the look at it around it. `written` is the text as it goes to the page, `plain` the same text by its letters, for
 * the code that stands there when the page shows less (not said: read back from `written`).
 */
export function ShownWhole({
  written,
  plain,
  live = NOTHING,
  onShown,
  children,
}: {
  readonly written: string;
  readonly plain?: string;
  readonly live?: LiveOnPage;
  /** Told whether the whole text stands on the page: `false` while it is still being read. */
  readonly onShown?: ((whole: boolean) => void) | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const box = useRef<HTMLDivElement | null>(null);
  // The text that was once drawn with less than all of it: it stays code, so nothing jumps back and forth under the reader.
  const [short, setShort] = useState<string | null>(null);
  const asCode = short === written;
  const signs = useMemo(() => signsOf(written), [written]);
  const told = useRef(onShown);
  told.current = onShown;
  const may = useRef(live);
  may.current = live;
  useLayoutEffect(() => {
    if (asCode) {
      told.current?.(true);
      return undefined;
    }
    const element = box.current;
    if (element === null) return undefined;
    let last: boolean | undefined;
    const say = (whole: boolean): void => {
      if (whole !== last) told.current?.(whole);
      last = whole;
    };
    const look = (): void => {
      // A page that is out of sight (another tab in front) says nothing about its words: it is looked at when it is shown.
      if (element.querySelector(`[${PENDING_PROSE_ATTRIBUTE}]`) !== null || !seen(element)) say(false);
      else if (standsWhole(element, signs, may.current)) say(true);
      else {
        say(false);
        setShort(written);
      }
    };
    look();
    const changes = new MutationObserver(look);
    changes.observe(element, {
      attributes: true,
      attributeFilter: [PENDING_PROSE_ATTRIBUTE, 'hidden', 'href', 'open', 'src'],
      characterData: true,
      childList: true,
      subtree: true,
    });
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(look);
    sizes?.observe(element);
    return () => {
      changes.disconnect();
      sizes?.disconnect();
    };
  }, [asCode, signs, written]);
  return (
    <div data-shown-whole={asCode ? 'code' : 'page'} ref={box}>
      {asCode ? (
        <pre className="md" style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
          {everySignSeen(plain ?? plainOf(written))}
        </pre>
      ) : (
        children
      )}
    </div>
  );
}
