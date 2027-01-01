import { afterEach, beforeEach, expect, test } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { pageClock } from '../../../support/app/page-clock.ts';

ensureDom();
const clock = pageClock();

/** Six messages, each 300 px high unless said otherwise; the chat is 600 px high. */
const ENTRIES: TranscriptEntry[] = Array.from({ length: 6 }, (_, index) => ({
  id: `m${index}`,
  kind: 'user',
  text: `Message ${index}.`,
}));
const heights = new Map<number, number>();
const heightOf = (index: number): number => heights.get(index) ?? 300;

let view: Mounted;
let layouts: (() => void)[] = [];
const real = {
  rect: globalThis.Element.prototype.getBoundingClientRect,
  observer: globalThis.ResizeObserver,
  heights: [rememberOwn(HTMLElement.prototype, 'scrollHeight'), rememberOwn(HTMLElement.prototype, 'clientHeight')],
};

const log = (): HTMLElement => must(view.container.querySelector<HTMLElement>('[role="log"]'), 'the chat');
const messages = (): readonly Element[] => [...log().querySelectorAll('[data-transcript-kind]')];
const sum = (count: number): number =>
  Array.from({ length: count }, (_, index) => heightOf(index)).reduce((a, b) => a + b, 0);
/** Where a message begins on the screen. */
const topOf = (index: number): number => sum(index) - log().scrollTop;

/** Every chat has its heights from the moment it stands in the page, as in a browser. */
const layOut = (): void => {
  const ofChat = (height: () => number) => ({
    configurable: true,
    get(this: Element) {
      return this.matches('[role="log"]') ? height() : 0;
    },
  });
  Object.defineProperty(
    HTMLElement.prototype,
    'scrollHeight',
    ofChat(() => sum(6)),
  );
  Object.defineProperty(
    HTMLElement.prototype,
    'clientHeight',
    ofChat(() => 600),
  );
  globalThis.Element.prototype.getBoundingClientRect = function (this: Element) {
    const chat = this.closest('[role="log"]');
    if (chat === null) return new DOMRect();
    if (this === chat) return new DOMRect(0, 0, 390, 600);
    if (this.matches('[data-transcript-piece]')) return new DOMRect(0, -chat.scrollTop, 390, sum(6));
    const index = [...chat.querySelectorAll('[data-transcript-kind]')].indexOf(this);
    return index < 0 ? new DOMRect() : new DOMRect(0, sum(index) - chat.scrollTop, 390, heightOf(index));
  };
};

beforeEach(async () => {
  heights.clear();
  layouts = [];
  globalThis.ResizeObserver = class {
    constructor(callback: () => void) {
      layouts.push(callback);
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
  view = await mount(<Transcript daemonId="d" entries={ENTRIES} sessionId="s" />);
  layOut();
});
afterEach(async () => {
  globalThis.Element.prototype.getBoundingClientRect = real.rect;
  globalThis.ResizeObserver = real.observer;
  for (const restore of real.heights) restore();
  await view.unmount();
});

const scrolled = (top: number) =>
  interact(() => {
    log().scrollTop = top;
    log().dispatchEvent(new Event('scroll'));
  });
/** The reader turns the wheel up to `top` and rests there. */
const readsAt = async (top: number): Promise<void> => {
  await scrolled(1_200);
  await interact(() => {
    log().dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }));
  });
  await scrolled(top);
  await clock.wait(200);
};
/** A message gets another height, and the browser says so before it draws. */
const becomes = (index: number, height: number) =>
  interact(() => {
    heights.set(index, height);
    for (const layout of layouts) layout();
  });

test('the line a person reads stays while messages above it get another height, one after the other', async () => {
  await readsAt(700);
  expect(topOf(3)).toBe(200);
  await becomes(0, 365);
  expect(topOf(3)).toBe(200);
  await becomes(1, 210);
  expect(topOf(3)).toBe(200);
  await becomes(2, 900);
  expect(topOf(3)).toBe(200);
});

test('the line does not creep: the browser rounds each step and tells of it a frame later, when more has changed', async () => {
  const { set, get } = must(Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'), 'scrollTop') as {
    set: (top: number) => void;
    get: () => number;
  };
  Object.defineProperty(log(), 'scrollTop', {
    configurable: true,
    get: () => get.call(log()),
    set: (top: number) => set.call(log(), Math.floor(top)),
  });
  await readsAt(700);
  for (let step = 1; step <= 40; step += 1) {
    await becomes(0, 300 + step * 10.6);
    // The next message above is already another when the browser tells of the chat's own step.
    heights.set(1, 300 - step * 2);
    await interact(() => {
      log().dispatchEvent(new Event('scroll'));
    });
  }
  await becomes(1, 220);
  expect(Math.abs(topOf(3) - 200)).toBeLessThan(1.01);
});

test('the line stays when the mouse comes to rest on another message, and the time goes with it', async () => {
  await readsAt(700);
  await becomes(2, 318);
  expect(topOf(3)).toBe(200);
  // The message above gives its room to the line itself: all of it together is as high as before, so no layout is told of.
  await interact(() => {
    heights.set(2, 300);
    heights.set(3, 318);
    must(messages()[3], 'the line').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  });
  expect(topOf(3)).toBe(200);
});

test('a chat opened again stands at its line, though the mouse rests on the message above before the browser tells of the step', async () => {
  const name = must((messages()[3] as HTMLElement).dataset['transcriptRow'], 'the name of the line');
  await view.unmount();
  layouts = [];
  const place = { read: () => ({ top: 700, atLatest: false, rows: [{ row: name, at: 200 }] }), write: () => {} };
  view = await mount(<Transcript daemonId="d" entries={ENTRIES} readingPosition={place} sessionId="s" />);
  expect(topOf(3)).toBe(200);
  await becomes(2, 318);
  expect(topOf(3)).toBe(200);
});

const pressOn = (index: number) =>
  interact(() => {
    must(messages()[index], 'the message').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

test('what a press opens in a message that begins above the edge grows where the person looks', async () => {
  await readsAt(700);
  expect(topOf(2)).toBe(-100);
  await pressOn(2);
  await becomes(2, 900);
  expect(topOf(2)).toBe(-100);
  // More of it comes later, and a message above gets another height too.
  await becomes(2, 1_100);
  expect(topOf(2)).toBe(-100);
  await becomes(0, 365);
  expect(topOf(2)).toBe(-100);
  // Closed again: its top stays where it is.
  await pressOn(2);
  await becomes(2, 300);
  expect(topOf(2)).toBe(-100);
  // From the next scroll on the first message in view is the line again.
  await readsAt(765);
  expect(topOf(3)).toBe(200);
  await becomes(2, 900);
  expect(topOf(3)).toBe(200);
});

test('nor does a fold in a message that stands wholly in view move anything, and what comes above it is put back', async () => {
  await readsAt(700);
  expect(topOf(4)).toBe(500);
  await pressOn(4);
  await becomes(4, 900);
  expect(log().scrollTop).toBe(700);
  await becomes(3, 340);
  expect(topOf(4)).toBe(500);
});

test('a press beside the messages leaves the line as it was', async () => {
  await readsAt(700);
  await interact(() => {
    log().dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await becomes(2, 900);
  expect(topOf(3)).toBe(200);
});

test('a chat in which words are marked is not written to: some browsers would let go of them', async () => {
  const other = document.createRange();
  other.selectNodeContents(document.head);
  window.getSelection()?.addRange(other);
  await readsAt(700);
  const marked = document.createRange();
  marked.selectNodeContents(must(messages()[3], 'the line'));
  try {
    await interact(() => {
      // A page holds one marked stretch: one that is there already, from another row, would stay and this one not be added.
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(marked);
    });
    expect(window.getSelection()?.rangeCount).toBe(1);
    await becomes(0, 365);
    expect(log().scrollTop).toBe(700);
  } finally {
    window.getSelection()?.removeAllRanges();
  }
});

test('what changes below the line moves nobody', async () => {
  await readsAt(700);
  await becomes(4, 900);
  expect(log().scrollTop).toBe(700);
});

test('a browser that held the line by itself is left alone', async () => {
  await readsAt(700);
  log().scrollTop = 765;
  await becomes(0, 365);
  expect(log().scrollTop).toBe(765);
});

test('a chat that is still moving is not written to: a fling would stop', async () => {
  await readsAt(700);
  await scrolled(650);
  await becomes(0, 365);
  expect(log().scrollTop).toBe(650);
  // At rest again, and the line of now is the one that is held.
  await clock.wait(200);
  await becomes(1, 400);
  expect(log().scrollTop).toBe(750);
});

test('nor is one under a finger', async () => {
  await readsAt(700);
  await interact(() => {
    log().dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
  await becomes(0, 365);
  expect(log().scrollTop).toBe(700);
});

test('a message longer than the screen is a line too', async () => {
  heights.set(2, 2_000);
  await readsAt(900);
  expect(topOf(2)).toBe(-300);
  await becomes(0, 365);
  expect(topOf(2)).toBe(-300);
});
