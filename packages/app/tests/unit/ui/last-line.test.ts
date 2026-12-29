import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { endInSight, firstLineInSight, lastLineInSight, leadTo } from '../../../src/ui/last-line.ts';
import '../../support/dom.ts';

/** This page has no layout of its own: every part stands where a row puts it, and the words of a part in the rows it is given. */
const rowsOf = new WeakMap<Element, readonly DOMRect[]>();
const over: { hit: (x: number, y: number) => Element | null } = { hit: () => null };
const had = { find: document.elementFromPoint, rects: Range.prototype.getClientRects };
let page: HTMLElement;

const at = (element: Element, top: number, bottom: number, left = 0, right = 300): void => {
  element.getBoundingClientRect = () => new DOMRect(left, top, right - left, bottom - top);
};
const words = (element: Element, ...rows: readonly (readonly [number, number])[]): void => {
  const places = rows.map(([top, bottom]) => new DOMRect(8, top, 200, bottom - top));
  rowsOf.set(element, places);
  at(element, places[0]?.top ?? 0, places.at(-1)?.bottom ?? 0);
};
const find = (what: string): HTMLElement => {
  const element = page.querySelector<HTMLElement>(what);
  if (element === null) throw new Error(`no ${what}`);
  return element;
};
/** A part that scrolls (`#around`, 100 to 400) with a text in it, a mark after the text, and buttons beside it. */
const draw = (text: string): void => {
  page.innerHTML = `<div id="around" style="overflow-y:auto"><section id="text">${text}<span id="mark"></span></section></div><div id="foot"></div>`;
  at(find('#around'), 100, 400);
  Object.defineProperty(find('#around'), 'clientHeight', { configurable: true, value: 300 });
  Object.defineProperty(find('#around'), 'scrollHeight', { configurable: true, value: 900 });
  over.hit = () => find('#text');
};
const seen = (began = false): boolean => endInSight(find('#mark'), find('#text'), began);

beforeEach(() => {
  page = document.createElement('div');
  document.body.append(page);
  document.elementFromPoint = (x, y) => over.hit(x, y);
  Range.prototype.getClientRects = function (this: Range) {
    const part = this.startContainer instanceof Element ? this.startContainer : this.startContainer.parentElement;
    return (part === null ? [] : (rowsOf.get(part) ?? [])) as unknown as DOMRectList;
  };
});
afterEach(() => {
  page.remove();
  document.elementFromPoint = had.find;
  Range.prototype.getClientRects = had.rects;
});

describe('the end of a text is its last line, not the place after it', () => {
  it('the frame under the last line is in sight and the words are above the edge: not seen', () => {
    draw('<p id="a">one</p><p id="b">two</p>');
    words(find('#a'), [60, 76]);
    words(find('#b'), [80, 96]);
    at(find('#mark'), 104, 105);
    at(find('#text'), 50, 106);
    expect(seen()).toBe(false);
    expect(lastLineInSight(find('#text'))).toBe(false);
  });

  it('a text that fits is seen by its last line only when its first line was in sight before', () => {
    draw('<p id="a">one</p><p id="b">two</p>');
    at(find('#text'), 90, 170);
    at(find('#mark'), 168, 169);
    words(find('#a'), [92, 108]);
    words(find('#b'), [140, 156]);
    expect([firstLineInSight(find('#text')), lastLineInSight(find('#text'))]).toEqual([false, true]);
    expect([seen(), seen(true)]).toEqual([false, true]);
    // One who has the last line before the eyes is led to the first one, everybody else to the end.
    expect(leadTo(find('#text'))).toBe('start');
    words(find('#a'), [102, 118]);
    expect(firstLineInSight(find('#text'))).toBe(true);
    expect(leadTo(find('#text'))).toBe('end');
    words(find('#b'), [440, 456]);
    words(find('#a'), [92, 108]);
    expect(leadTo(find('#text'))).toBe('end');
  });

  it('a text taller than its room is seen by its last line; 48 pixels less than the room is the most that fits', () => {
    draw('<p id="a">one</p><p id="b">two</p>');
    at(find('#text'), 0, 390);
    at(find('#mark'), 380, 381);
    words(find('#b'), [360, 376]);
    // 253 pixels and 48 are more than the 300 there are.
    words(find('#a'), [123, 139]);
    over.hit = (_x, y) => (y < 150 ? find('#foot') : find('#text'));
    expect(seen()).toBe(true);
    words(find('#a'), [124, 140]);
    expect(seen()).toBe(false);
  });

  it('a box that holds all it has cuts nothing off, so it says nothing about the room', () => {
    draw('<div id="box" style="overflow-x:auto;overflow-y:auto"><p id="a">one</p><p id="b">two</p></div>');
    at(find('#text'), 60, 200);
    at(find('#box'), 60, 190);
    at(find('#mark'), 195, 196);
    Object.defineProperty(find('#box'), 'clientHeight', { configurable: true, value: 130 });
    Object.defineProperty(find('#box'), 'scrollHeight', { configurable: true, value: 130 });
    words(find('#a'), [70, 86]);
    words(find('#b'), [160, 176]);
    // The first line is above the edge: the text would fit, so it is not seen.
    expect(seen()).toBe(false);
  });

  it('counts the last drawn row of a line that wraps, whole, inside every part that cuts it off', () => {
    draw('<p id="a">a line that wraps</p>');
    at(find('#text'), 0, 390);
    at(find('#mark'), 380, 381);
    words(find('#a'), [20, 36], [366, 382], [386, 402]);
    expect(seen()).toBe(true);
    words(find('#a'), [20, 36], [366, 382], [388, 404]);
    expect(seen()).toBe(false);
  });

  it('a part over any end of the line, or over the whole page, hides it', () => {
    draw('<p id="a">one</p>');
    at(find('#text'), 110, 200);
    at(find('#mark'), 190, 191);
    words(find('#a'), [120, 136]);
    expect(seen(true)).toBe(true);
    for (const isCovered of [(x: number) => x < 12, (x: number) => x > 200]) {
      over.hit = x => (isCovered(x) ? find('#foot') : find('#text'));
      expect(lastLineInSight(find('#text'))).toBe(false);
    }
    over.hit = () => null;
    expect(lastLineInSight(find('#text'))).toBe(false);
    over.hit = () => document.body;
    expect(lastLineInSight(find('#text'))).toBe(false);
    over.hit = () => find('#around');
    expect(lastLineInSight(find('#text'))).toBe(true);
  });

  it('a line that was moved out sideways is not in sight', () => {
    draw('<p id="a">one</p>');
    words(find('#a'), [120, 136]);
    find('#around').style.overflowX = 'auto';
    at(find('#around'), 100, 400, 250, 400);
    expect(lastLineInSight(find('#text'))).toBe(false);
    at(find('#around'), 100, 400, 0, 400);
    expect(lastLineInSight(find('#text'))).toBe(true);
  });

  it('words for a screen reader and empty lines are no line; the lowest words are, wherever they stand, a name that can be pressed too', () => {
    draw(
      '<p id="low">low</p><p id="b">two</p><div id="heard" style="overflow-x:hidden;overflow-y:hidden"><p id="d">heard</p></div><p id="e"> \n </p><button id="c">:birch</button>',
    );
    words(find('#low'), [500, 516]);
    words(find('#b'), [200, 216]);
    words(find('#c'), [200, 216]);
    words(find('#e'), [620, 636]);
    words(find('#d'), [660, 676]);
    at(find('#heard'), 660, 661, 0, 1);
    expect(lastLineInSight(find('#text'))).toBe(false);
    words(find('#low'), [180, 196]);
    expect(lastLineInSight(find('#text'))).toBe(true);
    words(find('#c'), [600, 616]);
    expect(lastLineInSight(find('#text'))).toBe(false);
  });

  it('a picture at the end counts by its lower edge, so a tall one never holds for good', () => {
    draw('<p id="a">one</p><img id="b" alt="">');
    words(find('#a'), [-900, -884]);
    at(find('#text'), -910, 392);
    at(find('#mark'), 390, 391);
    at(find('#b'), -800, 388);
    expect(seen()).toBe(true);
    at(find('#b'), -800, 410);
    expect(lastLineInSight(find('#text'))).toBe(false);
  });

  it('of a picture in a box that hides the rest, what the box leaves counts; words that are folded away do not', () => {
    draw(
      '<p id="a">one</p><div id="box" style="overflow-x:hidden;overflow-y:hidden"><img id="b" alt=""></div><p id="c">folded</p>',
    );
    words(find('#a'), [-600, -584]);
    at(find('#text'), -610, 392);
    at(find('#box'), 80, 380);
    at(find('#b'), -100, 800);
    words(find('#c'), [700, 716]);
    find('#c').checkVisibility = () => false;
    expect(lastLineInSight(find('#text'))).toBe(true);
    at(find('#box'), 110, 410);
    expect(lastLineInSight(find('#text'))).toBe(false);
  });

  it('the way to the end moves what scrolls inside the text as well', () => {
    draw('<div id="box" style="overflow-x:auto;overflow-y:auto"><p id="a">one</p><p id="b">two</p></div>');
    at(find('#box'), 110, 300);
    at(find('#text'), 110, 310);
    Object.defineProperty(find('#box'), 'scrollHeight', { configurable: true, value: 700 });
    words(find('#a'), [112, 128]);
    words(find('#b'), [640, 656]);
    // The last written line stands 24 pixels over the lower edge of the box then.
    expect([leadTo(find('#text')), find('#box').scrollTop]).toEqual(['end', 656 + 24 - 300]);
    // Its last line is in sight and its first is not: a long text still leads to its end, one that fits to its start.
    Object.defineProperty(find('#box'), 'clientHeight', { configurable: true, value: 290 });
    words(find('#a'), [-300, -284]);
    words(find('#b'), [270, 286]);
    find('#box').scrollTop = 200;
    expect([leadTo(find('#text')), find('#box').scrollTop]).toEqual(['end', 200 + 286 + 24 - 300]);
    words(find('#a'), [60, 76]);
    expect([leadTo(find('#text')), find('#box').scrollTop]).toEqual(['start', 0]);
  });

  it('a screen of empty lines after the last written one: the line alone says it, for the mark never stands beside it', () => {
    draw('<p id="a">one</p><p id="b">two</p>');
    at(find('#text'), 100, 700);
    words(find('#a'), [110, 126]);
    words(find('#b'), [200, 216]);
    at(find('#mark'), 600, 601);
    expect(seen(true)).toBe(true);
    // One pixel less than the 300 there are, with the 48 beside them: the two can stand together, so the mark is asked for.
    at(find('#mark'), 450, 451);
    expect(seen(true)).toBe(false);
    at(find('#mark'), 390, 391);
    expect(seen(true)).toBe(true);
    // The text itself is not at its own end.
    Object.defineProperty(find('#text'), 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(find('#text'), 'scrollHeight', { configurable: true, value: 160 });
    expect(seen(true)).toBe(false);
  });

  it('asks once for a piece of words what cuts it off, not for each of its rows', () => {
    draw('<p id="a">many short rows</p>');
    at(find('#text'), 100, 390);
    words(find('#a'), ...Array.from({ length: 200 }, (_, row) => [row, row + 16] as const));
    const had = globalThis.getComputedStyle;
    let asked = 0;
    globalThis.getComputedStyle = (...of) => {
      asked += 1;
      return had.apply(globalThis, of);
    };
    try {
      lastLineInSight(find('#text'));
    } finally {
      globalThis.getComputedStyle = had;
    }
    // The parts around it, once to find the line and once to look at it.
    expect(asked).toBeLessThan(30);
  });

  it('what is written inside a drawing is the drawing: its lower edge counts', () => {
    draw('<p id="a">one</p><svg id="b"><text id="c">far below</text></svg>');
    words(find('#a'), [110, 126]);
    words(find('#c'), [700, 716]);
    at(find('#text'), 100, 392);
    at(find('#b'), 130, 388);
    expect(lastLineInSight(find('#text'))).toBe(true);
  });

  it('of words in one long piece only the outer end is measured, without the empty lines after it', () => {
    draw('<p id="a"></p>');
    at(find('#text'), 0, 390);
    const written = `${'line\n'.repeat(2_000)}last\n\n\n`;
    find('#a').textContent = written;
    at(find('#a'), 0, 390);
    const asked: string[] = [];
    Range.prototype.getClientRects = function (this: Range) {
      asked.push(this.toString());
      return [new DOMRect(8, 360, 200, 16)] as unknown as DOMRectList;
    };
    lastLineInSight(find('#text'));
    firstLineInSight(find('#text'));
    expect(asked.map(part => part.length)).toEqual([2_000, 2_000]);
    expect([asked[0]?.endsWith('\nlast'), asked[1]?.startsWith('line\nline')]).toEqual([true, true]);
  });

  it('where nothing to read is drawn it is not seen, unless nothing at all is laid out', () => {
    draw('');
    expect(lastLineInSight(find('#text'))).toBe(true);
    at(find('#text'), 110, 200);
    expect(lastLineInSight(find('#text'))).toBe(false);
  });
});
