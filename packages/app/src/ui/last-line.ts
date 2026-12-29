/**
 * THE LAST LINE OF A TEXT, AS IT STANDS ON THE SCREEN NOW: where it is, and whether a person has it before the eyes. A mark after the text says too little: under
 * the last line lie the frame of a command and its padding, so such a mark can be in sight with not one word of the text. Everything here measures at the moment
 * it is asked and keeps nothing: a text that loads late has another last line.
 */

/** Pixels: a scroll position is a broken number on some screens, so an edge is met within these few. */
export const EDGE_NEAR = 4;
/** Pixels of a line that may be cut off: the room of its letters is a little higher than they are. */
const LINE_OFF = 2;
/** What a person reads last may stand under other parts (the last cells of a table), so this many of the outermost parts are looked at. */
const PARTS = 40;
/** Of a picture this much of its edge is asked for: the whole of a tall one never fits. */
const PICTURE_EDGE = 24;
/** A box has room when this much is left beside it: the way to the end leaves a gap under it. */
const ROOM_LEFT = 48;

const PICTURES = 'img, svg, canvas, video, iframe, object';
/** Of words that stand in one piece only this many signs at the outer end are measured: thousands of lines cost time at every look. */
const SIGNS = 2_000;
const CUTS = /auto|scroll|hidden|clip/u;
const HIDES = /hidden|clip/u;

/** A stretch of the screen, as `getBoundingClientRect` gives it. */
type Place = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>;

/** A line where it stands, with the part it is drawn in. */
interface Line {
  readonly place: Place;
  readonly inside: Element;
}

/** The boxes around a part that can cut something off, from the inside out. */
const cuttersOf = (
  inside: Element | null,
): readonly { readonly box: Element; readonly x: boolean; readonly y: boolean }[] => {
  const found: { box: Element; x: boolean; y: boolean }[] = [];
  for (let box = inside; box !== null; box = box.parentElement) {
    if (box === document.body || box === document.documentElement) continue;
    const { overflowX, overflowY } = getComputedStyle(box);
    const x = CUTS.test(overflowX);
    const y = CUTS.test(overflowY);
    if (x || y) found.push({ box, x, y });
  }
  return found;
};

const isTiny = (box: Element): boolean => {
  const { width, height } = box.getBoundingClientRect();
  return width <= 1 || height <= 1;
};

/** What the boxes in this text that hide the rest for good (nobody can scroll them) leave of a picture: a tall one is moved about in such a box. */
const leftOf = (picture: Element, text: Element): DOMRect => {
  const { left, top, bottom, width } = picture.getBoundingClientRect();
  let from = top;
  let to = bottom;
  for (const { box } of cuttersOf(picture.parentElement)) {
    if (!text.contains(box) || !HIDES.test(getComputedStyle(box).overflowY)) continue;
    const edge = box.getBoundingClientRect();
    from = Math.max(from, edge.top);
    to = Math.min(to, edge.bottom);
  }
  return new DOMRect(left, from, width, Math.max(0, to - from));
};

/**
 * Whether that place is on the screen now: inside the window and inside every box around it that cuts off what is over its edge, with nothing of another part
 * lying over it. `off`: how many pixels of it may be cut off.
 */
const isPlaceInSight = (place: Place, inside: Element | null, text: Element, off: number): boolean => {
  if (document.visibilityState === 'hidden') return false;
  const { top, bottom, left, right } = place;
  /** The part of the screen all those boxes leave. */
  let from = 0;
  let to = window.innerHeight;
  let first = 0;
  let last = window.innerWidth;
  const isWithin = (low: number, high: number): boolean => {
    from = Math.max(from, low);
    to = Math.min(to, high);
    return top >= low - off && bottom <= high + off;
  };
  for (const { box, x, y } of cuttersOf(inside)) {
    const edge = box.getBoundingClientRect();
    if (x && edge.width > 0) {
      first = Math.max(first, edge.left);
      last = Math.min(last, edge.right);
    }
    if (y && !isWithin(edge.top, edge.bottom)) return false;
  }
  if (!isWithin(0, window.innerHeight)) return false;
  // No size: nothing is laid out (a test), so nothing can lie over it.
  if (right <= left) return true;
  const start = Math.max(left, first);
  const stop = Math.min(right, last);
  // Moved out sideways.
  if (stop <= start) return false;
  // Under its top, its middle and over its foot, so half a line under a head that sticks is none; for a mark of no height a little over it, inside the text and never on its edge.
  // Letters set close stand some pixels out of the text's own box: the part beside the text lies there, and that is no cover. So it is asked no further than one
  // pixel inside that box, and never past the line's middle (a text can hang out of a box of a fixed height).
  const own = text.getBoundingClientRect();
  const middle = (top + bottom) / 2;
  const heights =
    bottom - top > EDGE_NEAR
      ? [
          Math.min(middle, Math.max(top + LINE_OFF, own.top + 1)),
          middle,
          Math.max(middle, Math.min(bottom - LINE_OFF, own.bottom - 1)),
        ]
      : [top - 2];
  const isClear = (x: number, height: number): boolean => {
    const hit = document.elementFromPoint(x, Math.max(from + 1, Math.min(to - 2, height)));
    if (hit === null) return false;
    // A part that takes no press yet shows what holds it, and that is no cover; the page itself is what shows where a dialog has switched it off, and that is one.
    return text.contains(hit) || (hit.contains(text) && hit !== document.body && hit !== document.documentElement);
  };
  return [Math.min(start + 2, stop), (start + stop) / 2, Math.max(stop - 2, start)].every(x =>
    heights.every(height => isClear(x, height)),
  );
};

/**
 * The first or the last line a person reads in this text: the outermost drawn row of its words, or the edge of a picture beyond them. `undefined`: nothing in it
 * has a size (nothing is laid out, or there is nothing to read).
 */
const lineOf = (text: Element, which: 'first' | 'last'): Line | undefined => {
  let found: Line | undefined;
  const take = (place: DOMRect, inside: Element, isDrawn: () => boolean): void => {
    if (place.width <= 1 || place.height <= 1) return;
    const isFurther =
      found === undefined || (which === 'last' ? place.bottom > found.place.bottom : place.top < found.place.top);
    // What only a screen reader is given (words, or a table beside a chart) stands in a box of one pixel.
    if (isFurther && isDrawn()) found = { place, inside };
  };
  const parts = document.createTreeWalker(text, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const next = (): Node | null => (which === 'last' ? parts.previousNode() : parts.nextNode());
  let at: Node | null = text;
  if (which === 'last') {
    while (at.lastChild !== null) at = at.lastChild;
    parts.currentNode = at;
  }
  for (let left = PARTS; at !== null && left > 0; at = next()) {
    if (at === text) continue;
    const inside: Element | null = at instanceof Element ? at : at.parentElement;
    // What stands inside a picture is the picture's.
    if (inside === null || inside.parentElement?.closest(PICTURES) || (inside !== at && inside.matches(PICTURES)))
      continue;
    // Folded away, or hidden: it has a size and is not drawn.
    if (inside.checkVisibility?.({ visibilityProperty: true }) === false) continue;
    /** Asked once for each piece of words, however many rows it has. */
    let drawn: boolean | undefined;
    const isDrawn = (): boolean => {
      drawn ??= !cuttersOf(inside).some(({ box }) => isTiny(box));
      return drawn;
    };
    if (at instanceof Element) {
      if (!at.matches(PICTURES)) continue;
      const { left: x, top, bottom, width } = leftOf(at, text);
      const edge = Math.min(bottom - top, PICTURE_EDGE);
      take(new DOMRect(x, which === 'last' ? bottom - edge : top, width, edge), at.parentElement ?? text, isDrawn);
    } else {
      const written = at.textContent ?? '';
      if (written.trim() === '') continue;
      const words = document.createRange();
      const begin = written.length - written.trimStart().length;
      const stop = written.trimEnd().length;
      words.setStart(at, which === 'last' ? Math.max(begin, stop - SIGNS) : begin);
      words.setEnd(at, which === 'last' ? stop : Math.min(stop, begin + SIGNS));
      for (const row of words.getClientRects()) take(row, inside, isDrawn);
    }
    left -= 1;
  }
  return found;
};

const isLineInSight = (line: Line, text: Element): boolean => isPlaceInSight(line.place, line.inside, text, LINE_OFF);

/** Nothing at all is laid out (a test): nothing can be asked of the eyes then. */
const isNothingDrawn = (text: Element): boolean => text.getBoundingClientRect().width === 0;

/** Whether the last line of this text stands whole on the screen now, with nothing over it. Where nothing to read is found it is not seen, unless nothing at all is laid out (a test). */
export const lastLineInSight = (text: Element): boolean => {
  const line = lineOf(text, 'last');
  return line === undefined ? isNothingDrawn(text) : isLineInSight(line, text);
};

/** How high the room is that a box which scrolls has for what is brought into sight: a head that sticks at its top takes some of it, and the box says so. */
const roomIn = (box: Element): number => {
  const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(box);
  return box.clientHeight - (Number.parseFloat(scrollPaddingTop) || 0) - (Number.parseFloat(scrollPaddingBottom) || 0);
};

/** Whether the box this text stands in has room as a whole in all that scrolls around it: with the keyboard open a chat is much lower than the window. */
export const boxHasRoom = (text: Element): boolean =>
  cuttersOf(text.parentElement)
    .filter(({ y }) => y)
    .every(({ box }) => text.getBoundingClientRect().height + ROOM_LEFT <= roomIn(box)) &&
  text.getBoundingClientRect().height + ROOM_LEFT <= window.innerHeight;

/** Whether the first line stands whole on the screen now. */
export const firstLineInSight = (text: Element): boolean => {
  const first = lineOf(text, 'first');
  return first !== undefined && isLineInSight(first, text);
};

/**
 * Whether the end of a text is what a person has before the eyes: the mark after it and its last line. `began`: its first line was in sight before; every text
 * asks for that, a long one too. Before, and not at the same moment: a head that stays over the text can take the room for both at once, and then the yes would
 * never come; scrolled up and down again it always does.
 */
export const endInSight = (mark: Element, text: Element, began: boolean): boolean => {
  if (!isPlaceInSight(mark.getBoundingClientRect(), mark.parentElement, text, EDGE_NEAR)) return false;
  const last = lineOf(text, 'last');
  if (last === undefined) return isNothingDrawn(text);
  return isLineInSight(last, text) && (began || lineOf(text, 'first') === undefined);
};

/** Stands on the text as long as its first line counts as seen. */
export const BEGAN_MARK = 'data-read-began';
/** The longest a press on the way waits for the first line to count: the clock's looks for it take a third of a second. */
const COUNTS_WITHIN = 1_500;
/** What a person does to the page. The way's own move scrolls it too, so a scroll alone says nothing. */
const BY_HAND = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

/**
 * The first line stands in sight and does not count yet, so neither side is the right one now: `then` is called once it counts. Whatever the person does meanwhile
 * ends that, so the page never moves under a hand. `undefined`: there is nothing to wait for. Else the way to end it.
 */
export const onceFirstCounts = (text: Element, then: () => void): (() => void) | undefined => {
  if (text.hasAttribute(BEGAN_MARK) || !firstLineInSight(text) || typeof MutationObserver === 'undefined')
    return undefined;
  const marks = new MutationObserver(() => {
    if (!text.hasAttribute(BEGAN_MARK)) return;
    stop();
    then();
  });
  const late = setTimeout(() => stop(), COUNTS_WITHIN);
  const stop = (): void => {
    clearTimeout(late);
    marks.disconnect();
    for (const kind of BY_HAND) document.removeEventListener(kind, stop, { capture: true });
  };
  marks.observe(text, { attributes: true, attributeFilter: [BEGAN_MARK] });
  for (const kind of BY_HAND) document.addEventListener(kind, stop, { capture: true, passive: true });
  return stop;
};

type Side = 'start' | 'end';

/**
 * Where the way to the end leads: to the first line as long as that was not seen, and to the last one then; or to the `side` that is asked for.
 * What scrolls inside the text is brought there at once; the text itself is moved by who asks.
 */
export const leadTo = (text: Element, side?: Side): Side => {
  const first = lineOf(text, 'first');
  const isFirstMissing = !text.hasAttribute(BEGAN_MARK) && first !== undefined && !isLineInSight(first, text);
  const to = side ?? (isFirstMissing ? 'start' : 'end');
  const line = to === 'start' ? first : lineOf(text, 'last');
  for (const { box, y } of cuttersOf(line?.inside ?? null)) {
    if (y && text.contains(box)) box.scrollTop = to === 'end' ? box.scrollHeight : 0;
  }
  return to;
};

/**
 * Brings a text to the side `leadTo` names, by `go`. A press on the way always changes something: where that side is already where it can be, the way goes to
 * the other one, so nobody presses a line that does nothing.
 */
export const leadOn = (text: Element, go: (side: Side, isTry: boolean) => void): void => {
  const moving: Element[] = [];
  // From the last line outwards: a box inside the text can scroll too.
  for (let box: Element | null = lineOf(text, 'last')?.inside ?? text; box !== null; box = box.parentElement) {
    if (box.scrollHeight > box.clientHeight + EDGE_NEAR) moving.push(box);
  }
  const stood = moving.map(box => box.scrollTop);
  /** Tried at once and put back before anything is drawn. */
  const moves = (side: Side): boolean => {
    leadTo(text, side);
    go(side, true);
    const isMoved = moving.some((box, nth) => Math.abs(box.scrollTop - (stood[nth] ?? 0)) > 1);
    for (const [nth, box] of moving.entries()) box.scrollTop = stood[nth] ?? 0;
    return isMoved;
  };
  const side = leadTo(text);
  const other = side === 'start' ? 'end' : 'start';
  const to = moving.length > 0 && !moves(side) && moves(other) ? other : side;
  leadTo(text, to);
  go(to, false);
};
