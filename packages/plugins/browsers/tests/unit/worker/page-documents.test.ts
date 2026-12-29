import { describe, expect, it } from 'bun:test';
import type { BrowserInputEvent } from '../../../contract/wire/browser.ts';
import { PageDocuments, UNNAMED_GRACE_MS } from '../../../daemon/worker/page-documents.ts';

const PAGE = 'pg-2';
const TEXT: BrowserInputEvent = { kind: 'insertText', text: 'a whole pasted line' };
const WHEEL: BrowserInputEvent = { kind: 'mouse', type: 'mouseWheel', x: 1, y: 1, deltaX: 0, deltaY: 9 };
const key = (type: 'keyDown' | 'keyUp', code = 'Enter'): BrowserInputEvent => ({ kind: 'key', type, key: code, code });
const button = (type: 'mousePressed' | 'mouseReleased'): BrowserInputEvent => ({
  kind: 'mouse',
  type,
  x: 5,
  y: 6,
  button: 'left',
});

/** A page somebody watches, whose picture is on the screens. */
function shown() {
  const clock = { now: 1_000_000 };
  const documents = new PageDocuments(() => clock.now);
  documents.seen(PAGE);
  return { clock, documents, first: documents.number(PAGE) };
}

describe('the document an input is for', () => {
  it('takes input for a new document from its first picture on', () => {
    const { documents, first } = shown();
    const next = documents.replaced(PAGE, true);
    for (const named of [undefined, first, next])
      for (const input of [TEXT, WHEEL, key('keyDown'), button('mousePressed')])
        expect(documents.verdict(PAGE, input, true, named)).toBe('drop');
    expect(documents.isUnseen(PAGE)).toBe(true);
    documents.seen(PAGE);
    expect(documents.isUnseen(PAGE)).toBe(false);
    for (const input of [TEXT, WHEEL, key('keyDown'), button('mousePressed')])
      expect(documents.verdict(PAGE, input, true, next)).toBe('send');
  });

  it('takes an input for the document it names alone, however late it arrives', () => {
    const { clock, documents, first } = shown();
    documents.replaced(PAGE, true);
    documents.seen(PAGE);
    clock.now += 60_000;
    expect(documents.verdict(PAGE, TEXT, true, first)).toBe('drop');
    expect(documents.verdict(PAGE, TEXT, false, first)).toBe('drop');
  });

  it('takes an input that names none a moment after the first picture', () => {
    const { clock, documents } = shown();
    expect(documents.verdict(PAGE, TEXT, true)).toBe('send');
    documents.replaced(PAGE, true);
    documents.seen(PAGE);
    clock.now += UNNAMED_GRACE_MS - 100;
    documents.seen(PAGE);
    expect(documents.verdict(PAGE, TEXT, true)).toBe('drop');
    clock.now += 100;
    expect(documents.verdict(PAGE, TEXT, true)).toBe('send');
  });

  it('has nothing to wait for on a page nobody watched when it changed', () => {
    const { documents } = shown();
    documents.replaced(PAGE, false);
    expect(documents.verdict(PAGE, TEXT, false)).toBe('send');
    documents.seen(PAGE);
    expect(documents.verdict(PAGE, TEXT, true)).toBe('send');
  });

  it('lets go of what it holds as pressed, and of nothing else', () => {
    const { documents, first } = shown();
    for (const input of [key('keyDown'), button('mousePressed'), TEXT]) documents.sent(PAGE, input);
    documents.replaced(PAGE, true);
    expect(documents.verdict(PAGE, key('keyUp', 'KeyA'), true, first)).toBe('drop');
    for (const input of [key('keyUp'), button('mouseReleased')]) {
      expect(documents.verdict(PAGE, input, true, first)).toBe('release');
      documents.sent(PAGE, input);
      expect(documents.verdict(PAGE, input, true, first)).toBe('drop');
    }
  });

  it('never gives a number twice: not in one moment, not to a page that is there again, not after a restart', () => {
    const { clock, documents, first } = shown();
    const numbers = [first, documents.replaced(PAGE, true), documents.replaced(PAGE, true)];
    documents.forget(PAGE);
    numbers.push(documents.number(PAGE));
    clock.now += 1_000;
    numbers.push(new PageDocuments(() => clock.now).number(PAGE));
    expect(numbers).toEqual([...new Set(numbers)].toSorted((a, b) => a - b));
    expect(numbers.every(number => Number.isSafeInteger(number) && number >= 1)).toBe(true);
  });
});
