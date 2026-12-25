import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { modalIsOpen, watchRealAsk } from '../../../src/face/app/real-ask.ts';
import { installManualClock, type ManualClock } from '../../../src/testing/manual-clock.ts';
import { registerDom } from '../../support/dom.ts';

/** Something real asks (an approval, a sign-in, a passkey, a held change): the face leaves the screen. Read from the document. */

beforeAll(registerDom);
afterEach(() => {
  document.body.innerHTML = '';
});

const add = (html: string): HTMLElement => {
  const node = document.createElement('div');
  node.innerHTML = html;
  document.body.appendChild(node);
  return node;
};

describe('modalIsOpen', () => {
  test('a page with no modal asks nothing', () => {
    add('<main><button>Open</button></main>');
    expect(modalIsOpen(document.body)).toBe(false);
  });

  test.each([
    ['the passkey prompt, a modal dialog', '<div role="dialog" aria-modal="true">Confirm</div>'],
    ['an alert dialog', '<div role="alertdialog">Sure?</div>'],
    ['a native dialog', '<dialog open>Hi</dialog>'],
    ['a part that marks itself', '<div data-fy-real-ask>Code</div>'],
  ])('%s', (_name, html) => {
    add(html);
    expect(modalIsOpen(document.body)).toBe(true);
  });

  test('a dialog that is not modal asks nothing', () => {
    add('<div role="dialog">A tooltip</div>');
    expect(modalIsOpen(document.body)).toBe(false);
  });

  test('a modal that is not drawn asks nothing', () => {
    add('<div role="dialog" aria-modal="true" hidden>Gone</div><div role="alertdialog" aria-hidden="true">Gone</div>');
    expect(modalIsOpen(document.body)).toBe(false);
  });

  test('our own parts are not asked about', () => {
    const own = add('<div role="dialog" aria-modal="true">ours</div>');
    expect(modalIsOpen(document.body, own)).toBe(false);
  });
});

describe('watchRealAsk', () => {
  let clock: ManualClock;
  beforeEach(() => {
    clock = installManualClock();
  });
  afterEach(() => {
    clock.restore();
  });
  // The observer says it in a turn of the event loop; the read follows 50 ms later on the page clock.
  const settled = async (): Promise<void> => {
    await new Promise(resolve => setImmediate(resolve));
    clock.advance(60);
  };

  test('says the first answer at once, then only when it changes', async () => {
    const said: boolean[] = [];
    const stop = watchRealAsk(document.body, null, open => said.push(open));
    expect(said).toEqual([false]);
    const sheet = add('<div role="dialog" aria-modal="true">Allow?</div>');
    await settled();
    sheet.remove();
    await settled();
    stop();
    expect(said).toEqual([false, true, false]);
  });

  test('stops following when stopped', async () => {
    const said: boolean[] = [];
    const stop = watchRealAsk(document.body, null, open => said.push(open));
    stop();
    add('<div role="alertdialog">Late</div>');
    await settled();
    expect(said).toEqual([false]);
  });
});

describe('a window that opens is seen before the next press', () => {
  test('read inside the observer, with no timer moved', async () => {
    const said: boolean[] = [];
    const stop = watchRealAsk(document.body, null, open => said.push(open));
    add('<div role="dialog" aria-modal="true">Allow?</div>');
    // One turn of the event loop lets the observer run; the page clock is NOT moved, so no 50 ms timer fired.
    await new Promise(resolve => setImmediate(resolve));
    stop();
    expect(said).toEqual([false, true]);
  });
});
