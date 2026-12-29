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
/** A text fits when this much room is left beside it: the way to the end leaves a gap under it, and nobody may be sent where it can not be read. */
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
  // Its middle; for a mark of no height a little over it, inside the text and never on its edge.
  const y = Math.max(from + 1, Math.min(to - 2, bottom - top > EDGE_NEAR ? (top + bottom) / 2 : top - 2));
  const isClear = (x: number): boolean => {
    const hit = document.elementFromPoint(x, y);
    if (hit === null) return false;
    // A part that takes no press yet shows what holds it, and that is no cover; the page itself is what shows where a dialog has switched it off, and that is one.
    return text.contains(hit) || (hit.contains(text) && hit !== document.body && hit !== document.documentElement);
  };
  return [Math.min(start + 2, stop), (start + stop) / 2, Math.max(stop - 2, start)].every(isClear);
};

/**
 * The first or the last line a person reads in this text: the outermost drawn row of its words, or the edge of a picture beyond them. `undefined`: nothing in it
 * has a size (nothing is laid out, or there is nothing to read).
 */
const lineOf = (text: Element, which: 'first' | 'last'): Line | undefined => {
  let found: Line | undefined;
  const isFurther = (one: Place, than: Place): boolean =>
    which === 'last' ? one.bottom > than.bottom : one.top < than.top;
  const take = (rows: Iterable<DOMRect>, inside: Element): void => {
    let far: DOMRect | undefined;
    for (const row of rows)
      if (row.width > 1 && row.height > 1 && (far === undefined || isFurther(row, far))) far = row;
    if (far === undefined || (found !== undefined && !isFurther(far, found.place))) return;
    // What only a screen reader is given (words, or a table beside a chart) stands in a box of one pixel. Asked once for a piece of words, not for each row of it.
    if (!cuttersOf(inside).some(({ box }) => isTiny(box))) found = { place: far, inside };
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
    if (at instanceof Element) {
      if (!at.matches(PICTURES)) continue;
      const { left: x, top, bottom, width } = leftOf(at, text);
      const edge = Math.min(bottom - top, PICTURE_EDGE);
      take([new DOMRect(x, which === 'last' ? bottom - edge : top, width, edge)], at.parentElement ?? text);
    } else {
      const written = at.textContent ?? '';
      if (written.trim() === '') continue;
      const words = document.createRange();
      const begin = written.length - written.trimStart().length;
      const stop = written.trimEnd().length;
      words.setStart(at, which === 'last' ? Math.max(begin, stop - SIGNS) : begin);
      words.setEnd(at, which === 'last' ? stop : Math.min(stop, begin + SIGNS));
      take(words.getClientRects(), inside);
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

/** Whether everything from here down to there can stand on the screen at once, in what scrolls around this line. */
const standTogether = (from: Place, to: Place, line: Line): boolean => {
  const room = cuttersOf(line.inside)
    // A box that holds all it has cuts nothing off.
    .filter(({ box, y }) => y && box.scrollHeight > box.clientHeight + EDGE_NEAR)
    .reduce((least, { box }) => Math.min(least, box.clientHeight), window.innerHeight);
  return to.bottom - from.top + ROOM_LEFT <= room;
};
/** Whether the whole text, from its first line to its last, fits. */
const fitsOnScreen = (first: Line, last: Line): boolean => standTogether(first.place, last.place, last);

/** Whether the first line stands whole on the screen now. */
export const firstLineInSight = (text: Element): boolean => {
  const first = lineOf(text, 'first');
  return first !== undefined && isLineInSight(first, text);
};

/**
 * Whether the end of a text is what a person has before the eyes: the mark after it and its last line. `began`: its first line was in sight before. A text that
 * fits on the screen asks for that too. Before, and not at the same moment: a head that stays over the text can take the room for both at once, and then
 * the yes would never come; scrolled up and down again it always does. So does the mark: with a screen of empty lines after the last written one the two never stand
 * there together, and the line alone says it.
 */
export const endInSight = (mark: Element, text: Element, began: boolean): boolean => {
  const after = mark.getBoundingClientRect();
  const isMarkInSight =
    text.scrollTop + text.clientHeight >= text.scrollHeight - EDGE_NEAR &&
    isPlaceInSight(after, mark.parentElement, text, EDGE_NEAR);
  const last = lineOf(text, 'last');
  if (last === undefined) return isMarkInSight && isNothingDrawn(text);
  if (!isMarkInSight && standTogether(last.place, after, last)) return false;
  if (!isLineInSight(last, text)) return false;
  const first = began ? undefined : lineOf(text, 'first');
  return first === undefined || !fitsOnScreen(first, last);
};

/**
 * Where the way to the end leads: to the last line; in a text that fits, for one who has that before the eyes already, to the first line, which is what is still missing then.
 * What scrolls inside the text is brought there at once; the text itself is moved by who asks.
 */
export const leadTo = (text: Element): 'start' | 'end' => {
  const last = lineOf(text, 'last');
  const first = lineOf(text, 'first');
  const isFirstMissing =
    first !== undefined &&
    last !== undefined &&
    fitsOnScreen(first, last) &&
    isLineInSight(last, text) &&
    !isLineInSight(first, text);
  const side = isFirstMissing ? 'start' : 'end';
  const line = isFirstMissing ? first : last;
  for (const { box, y } of cuttersOf(line?.inside ?? null)) {
    if (!y || !text.contains(box)) continue;
    if (side === 'start') box.scrollTop = 0;
    // To the last written line, with a little room under it: after it may stand more empty lines than the box is high.
    else if (line !== undefined)
      box.scrollTop += line.place.bottom + ROOM_LEFT / 2 - box.getBoundingClientRect().bottom;
  }
  return side;
};
