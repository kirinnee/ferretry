import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import {
  boxHasRoom,
  endInSight,
  firstLineInSight,
  lastLineInSight,
  leadOn,
  leadTo,
  onceFirstCounts,
} from '../../../src/ui/last-line.ts';
import { installManualClock } from '../../../src/testing/manual-clock.ts';
import '../../support/dom.ts';

/** This page has no layout of its own: every part stands where a row puts it, and the words of a part in the rows it is given. */
const rowsOf = new WeakMap<Element, readonly DOMRect[]>();
const over: { hit: (x: number, y: number) => Element | null } = { hit: () => null };
let putBack: readonly (() => void)[] = [];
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
/** `began`: its first line was in sight before. */
const seen = (began = true): boolean => endInSight(find('#mark'), find('#text'), began);

beforeEach(() => {
  page = document.createElement('div');
  document.body.append(page);
  putBack = [rememberOwn(document, 'elementFromPoint'), rememberOwn(Range.prototype, 'getClientRects')];
  document.elementFromPoint = (x, y) => over.hit(x, y);
  Range.prototype.getClientRects = function (this: Range) {
    const part = this.startContainer instanceof Element ? this.startContainer : this.startContainer.parentElement;
    return (part === null ? [] : (rowsOf.get(part) ?? [])) as unknown as DOMRectList;
  };
});
afterEach(() => {
  page.remove();
  for (const back of putBack) back();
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

  it('a text is seen by its last line only when its first line was in sight before, however long it is', () => {
    draw('<p id="a">one</p><p id="b">two</p>');
    at(find('#text'), 90, 170);
    at(find('#mark'), 168, 169);
    words(find('#b'), [140, 156]);
    for (const top of [92, -900]) {
      words(find('#a'), [top, top + 16]);
      expect([firstLineInSight(find('#text')), lastLineInSight(find('#text'))]).toEqual([false, true]);
      expect([seen(false), seen(true)]).toEqual([false, true]);
      // It is led to its first line then, also before the last one is there.
      expect(leadTo(find('#text'))).toBe('start');
    }
    words(find('#a'), [102, 118]);
    expect(firstLineInSight(find('#text'))).toBe(true);
    expect(leadTo(find('#text'))).toBe('end');
  });

  it('of a first line that wraps only its first drawn row is asked for, so one taller than the room is seen as well', () => {
    draw('<p id="a">a very long line</p>');
    at(find('#text'), 100, 900);
    words(find('#a'), [102, 118], [122, 138], [882, 898]);
    expect(firstLineInSight(find('#text'))).toBe(true);
    words(find('#a'), [90, 106], [110, 126], [870, 886]);
    expect(firstLineInSight(find('#text'))).toBe(false);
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
    expect([leadTo(find('#text')), find('#box').scrollTop]).toEqual(['end', 700]);
    words(find('#a'), [-300, -284]);
    words(find('#b'), [270, 286]);
    expect([leadTo(find('#text')), find('#box').scrollTop]).toEqual(['start', 0]);
    // Its first line was seen before: only the end is left.
    find('#text').setAttribute('data-read-began', '');
    expect([leadTo(find('#text')), find('#box').scrollTop]).toEqual(['end', 700]);
  });

  it('a press on the way always changes something: where one side moves nothing it goes to the other', () => {
    draw('<p id="a">one</p><p id="b">two</p>');
    at(find('#text'), 110, 310);
    words(find('#a'), [112, 128]);
    words(find('#b'), [290, 306]);
    const around = find('#around');
    /** Where each side brings the scroll; the end is asked for first, the first line is in sight. */
    const goes = (places: { start: number; end: number }) => {
      const went: unknown[] = [];
      around.scrollTop = 50;
      leadOn(find('#text'), (side, isTry) => {
        went.push([side, isTry, around.scrollTop]);
        around.scrollTop = places[side];
      });
      return { went, stands: around.scrollTop };
    };
    // Nothing scrolls: there is nothing to try.
    Object.defineProperty(around, 'scrollHeight', { configurable: true, value: 300 });
    expect(goes({ start: 0, end: 90 }).went).toEqual([['end', false, 50]]);
    Object.defineProperty(around, 'scrollHeight', { configurable: true, value: 900 });
    expect(goes({ start: 0, end: 90 })).toEqual({
      went: [
        ['end', true, 50],
        ['end', false, 50],
      ],
      stands: 90,
    });
    expect(goes({ start: 0, end: 50 })).toEqual({
      went: [
        ['end', true, 50],
        ['start', true, 50],
        ['start', false, 50],
      ],
      stands: 0,
    });
    // It can go nowhere: it stays with the side that is missing.
    expect(goes({ start: 50, end: 50 }).went.at(-1)).toEqual(['end', false, 50]);
  });

  describe('a first line that stands in sight and does not count yet', () => {
    const settled = (): Promise<void> => Promise.resolve().then(() => Promise.resolve());
    const drawn = (top: number): HTMLElement => {
      draw('<p id="a">one</p>');
      at(find('#text'), 90, 170);
      words(find('#a'), [top, top + 16]);
      return find('#text');
    };

    it('is waited for: what follows is called once, when it counts', async () => {
      const text = drawn(110);
      let calls = 0;
      const stop = onceFirstCounts(text, () => {
        calls += 1;
      });
      expect(stop).toBeDefined();
      // Any other mark on it says nothing.
      text.setAttribute('aria-label', 'x');
      await settled();
      expect(calls).toBe(0);
      text.setAttribute('data-read-began', '');
      await settled();
      text.removeAttribute('data-read-began');
      text.setAttribute('data-read-began', '');
      await settled();
      expect(calls).toBe(1);
    });

    it('nothing is waited for when it counts already, or is not in sight', () => {
      const text = drawn(110);
      text.setAttribute('data-read-began', '');
      expect(onceFirstCounts(text, () => undefined)).toBeUndefined();
      expect(onceFirstCounts(drawn(20), () => undefined)).toBeUndefined();
    });

    it('whatever the person does ends it, and so does its own time and the one who asked', async () => {
      const clock = installManualClock();
      try {
        const enders: Record<string, (stop: () => void) => void> = {
          wheel: () => void document.dispatchEvent(new Event('wheel')),
          touchmove: () => void document.dispatchEvent(new Event('touchmove')),
          pointerdown: () => void document.dispatchEvent(new Event('pointerdown')),
          keydown: () => void document.dispatchEvent(new Event('keydown')),
          time: () => clock.advance(1_501),
          stop: stop => stop(),
        };
        for (const [name, end] of Object.entries(enders)) {
          const text = drawn(110);
          let calls = 0;
          const stop = onceFirstCounts(text, () => {
            calls += 1;
          });
          end(stop ?? (() => undefined));
          text.setAttribute('data-read-began', '');
          await settled();
          expect([name, calls]).toEqual([name, 0]);
        }
      } finally {
        clock.restore();
      }
    });
  });

  it('a box has room where it fits with 48 pixels to spare in what scrolls around it, not only in the window', () => {
    draw('<p id="a">one</p>');
    at(find('#text'), 0, 252);
    expect(boxHasRoom(find('#text'))).toBe(true);
    at(find('#text'), 0, 253);
    expect(boxHasRoom(find('#text'))).toBe(false);
    // What hides and does not scroll, and holds more than the window: there the window decides.
    Object.defineProperty(find('#around'), 'clientHeight', { configurable: true, value: 9_000 });
    at(find('#text'), 0, window.innerHeight - 48);
    expect(boxHasRoom(find('#text'))).toBe(true);
    at(find('#text'), 0, window.innerHeight - 47);
    expect(boxHasRoom(find('#text'))).toBe(false);
  });

  it('a head that sticks takes its room: a box that fits only under it has none', () => {
    draw('<p id="a">one</p>');
    at(find('#text'), 0, 152);
    find('#around').style.setProperty('scroll-padding-top', '100px');
    expect(boxHasRoom(find('#text'))).toBe(true);
    at(find('#text'), 0, 153);
    expect(boxHasRoom(find('#text'))).toBe(false);
  });

  it('a line half under a head is not in sight, and half under the buttons neither', () => {
    draw('<p id="a">one</p>');
    at(find('#text'), 110, 200);
    words(find('#a'), [120, 136]);
    const under = (isCovered: (y: number) => boolean): boolean => {
      over.hit = (_x, y) => (isCovered(y) ? find('#foot') : find('#text'));
      return firstLineInSight(find('#text'));
    };
    expect([under(() => false), under(y => y < 121), under(y => y > 135)]).toEqual([true, true, true]);
    expect([under(y => y < 127), under(y => y > 129)]).toEqual([false, false]);
  });

  it('letters that stand out of the box of the text are asked for only inside it', () => {
    draw('<p id="a">one</p>');
    at(find('#text'), 123, 133);
    words(find('#a'), [118, 138]);
    over.hit = (_x, y) => (y > 123 && y < 133 ? find('#text') : find('#foot'));
    expect([firstLineInSight(find('#text')), lastLineInSight(find('#text'))]).toEqual([true, true]);
  });

  it('of a text that hangs out of its own box the line is asked for where it is', () => {
    draw('<p id="a">one</p>');
    at(find('#text'), 110, 120);
    words(find('#a'), [130, 146]);
    const asked: number[] = [];
    over.hit = (_x, y) => {
      asked.push(y);
      return find('#text');
    };
    expect(lastLineInSight(find('#text'))).toBe(true);
    expect([Math.min(...asked), Math.max(...asked)]).toEqual([132, 138]);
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
