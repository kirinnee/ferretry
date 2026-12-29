import { describe, expect, it } from 'bun:test';
import { type Box, placeQuoteButton, wordsInView } from '../../../src/shared/quote-placement.ts';

const VIEW: Box = { left: 0, top: 0, right: 390, bottom: 800 };
const SIZE = { width: 80, height: 44 };
const line = (left: number, top: number, right: number): Box => ({ left, top, right, bottom: top + 20 });

describe('placeQuoteButton', () => {
  it('stands over the start of the words for a mouse', () => {
    const at = placeQuoteButton({
      first: line(100, 300, 380),
      last: line(10, 320, 60),
      size: SIZE,
      view: VIEW,
      touch: false,
    });
    expect(at).toEqual({ left: 100, top: 250 });
  });

  it('goes under the end of the words where the top has no room', () => {
    const at = placeQuoteButton({
      first: line(100, 20, 380),
      last: line(30, 40, 60),
      size: SIZE,
      view: VIEW,
      touch: false,
    });
    expect(at).toEqual({ left: 30, top: 66 });
  });

  it("stands under the words for a finger, clear of the handles and of the system's menu over them", () => {
    const at = placeQuoteButton({
      first: line(100, 300, 380),
      last: line(100, 320, 200),
      size: SIZE,
      view: VIEW,
      touch: true,
    });
    expect(at).toEqual({ left: 110, top: 368 });
  });

  it('leaves room for the system menu that a phone draws under words at the top of the screen', () => {
    const words = line(100, 30, 200);
    const at = placeQuoteButton({ first: words, last: words, size: SIZE, view: VIEW, touch: true });
    expect(at.top).toBe(50 + 28 + 56);
  });

  it('never leaves the screen, a phone keyboard included', () => {
    const words = line(360, 380, 389);
    const at = placeQuoteButton({ first: words, last: words, size: SIZE, view: { ...VIEW, bottom: 420 }, touch: true });
    expect(at).toEqual({ left: 390 - 8 - 80, top: 420 - 8 - 44 });
  });
});

describe('wordsInView', () => {
  it('says whether any marked line is inside the area that scrolls', () => {
    const area: Box = { left: 0, top: 100, right: 390, bottom: 500 };
    expect(wordsInView(line(0, 50, 10), line(0, 90, 10), area)).toBe(true);
    expect(wordsInView(line(0, 50, 10), line(0, 70, 10), area)).toBe(false);
    expect(wordsInView(line(0, 500, 10), line(0, 520, 10), area)).toBe(false);
  });
});
