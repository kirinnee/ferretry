import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, unregisterDom } from '@ferretry/app/testing';
import { type FingerScrolled, fingerScroll } from '../../../app/lib/finger-scroll.ts';

/** A pane of 20 rows, 10 px each. Below zero is older, as in xterm. */
let pane: HTMLElement;
let moved: number[];
let wheels: number[];
let stop: () => void;
let kind: 'normal' | 'alternate';
let mouse: 'none' | 'any';
afterAll(unregisterDom);
beforeEach(() => {
  ensureDom();
  moved = [];
  wheels = [];
  kind = 'normal';
  mouse = 'none';
  pane = document.createElement('div');
  const screen = document.createElement('div');
  screen.className = 'xterm-screen';
  Object.defineProperty(screen, 'clientHeight', { value: 200 });
  screen.addEventListener('wheel', event => wheels.push(event.deltaY));
  pane.append(screen);
  document.body.append(pane);
  const terminal = {
    rows: 20,
    scrollLines: (lines: number) => moved.push(lines),
    get buffer() {
      return { active: { type: kind } };
    },
    get modes() {
      return { mouseTrackingMode: mouse };
    },
  } as unknown as FingerScrolled;
  stop = fingerScroll(pane, terminal);
});
afterEach(() => {
  stop();
  pane.remove();
});

const touchOn = (on: Element | null, type: string, ...fingers: readonly (readonly [number, number])[]): Event => {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    touches: fingers.map(([clientX, clientY]) => ({ clientX, clientY })),
  });
  on?.dispatchEvent(event);
  return event;
};
const touch = (type: string, ...fingers: readonly (readonly [number, number])[]): Event =>
  touchOn(pane.firstElementChild, type, ...fingers);
const sum = (lines: readonly number[]): number => lines.reduce((all, line) => all + line, 0);

describe('one finger on a terminal', () => {
  it('moves the lines with it: down to older ones, up to newer ones, line by line', () => {
    touch('touchstart', [100, 100]);
    expect(touch('touchmove', [101, 112]).defaultPrevented).toBe(true);
    for (const y of [118, 124, 130, 136]) touch('touchmove', [101, y]);
    expect(sum(moved)).toBe(-3);
    touch('touchmove', [101, 90]);
    expect(sum(moved)).toBe(1);
  });

  it('goes on when the letters under the finger are drawn anew, and lets go of them at the end', () => {
    const letters = document.createElement('span');
    pane.firstElementChild?.append(letters);
    touchOn(letters, 'touchstart', [100, 100]);
    touchOn(letters, 'touchmove', [100, 120]);
    letters.remove();
    touchOn(letters, 'touchmove', [100, 150]);
    expect(sum(moved)).toBe(-5);
    touchOn(letters, 'touchend');
    expect(touchOn(letters, 'touchmove', [100, 190]).defaultPrevented).toBe(false);
    expect(sum(moved)).toBe(-5);
  });

  it('leaves a tap that slid a little alone, so the keyboard still opens', () => {
    touch('touchstart', [100, 100]);
    expect(touch('touchmove', [103, 106]).defaultPrevented).toBe(false);
    touch('touchend');
    expect(moved).toEqual([]);
  });

  it('leaves a sideways swipe alone, also when it turns down later', () => {
    touch('touchstart', [100, 100]);
    expect(touch('touchmove', [130, 110]).defaultPrevented).toBe(false);
    expect(touch('touchmove', [130, 180]).defaultPrevented).toBe(false);
    expect(moved).toEqual([]);
  });

  it('leaves two fingers alone, from the start and in the middle of a drag', () => {
    touch('touchstart', [100, 100], [200, 100]);
    touch('touchmove', [100, 160], [200, 40]);
    expect(moved).toEqual([]);
    touch('touchstart', [100, 100]);
    touch('touchmove', [100, 120]);
    touch('touchmove', [100, 160], [200, 40]);
    touch('touchmove', [100, 190]);
    expect(sum(moved)).toBe(-2);
  });

  it('ends with a long press that became a selection or a menu', () => {
    touch('touchstart', [100, 100]);
    pane.dispatchEvent(new Event('contextmenu'));
    expect(touch('touchmove', [100, 160]).defaultPrevented).toBe(false);
    expect(moved).toEqual([]);
  });

  it('gives a program that has the whole screen, or the mouse, a wheel, one notch per line', () => {
    kind = 'alternate';
    touch('touchstart', [100, 100]);
    touch('touchmove', [100, 130]);
    expect(wheels).toEqual([-1, -1, -1]);
    kind = 'normal';
    mouse = 'any';
    touch('touchmove', [100, 110]);
    expect(wheels).toEqual([-1, -1, -1, 1, 1]);
    expect(moved).toEqual([]);
  });

  it('does nothing before the emulator has drawn, and nothing after it ended', () => {
    pane.firstElementChild?.classList.remove('xterm-screen');
    touch('touchstart', [100, 100]);
    touch('touchmove', [100, 160]);
    pane.firstElementChild?.classList.add('xterm-screen');
    stop();
    touch('touchstart', [100, 100]);
    touch('touchmove', [100, 160]);
    expect(moved).toEqual([]);
  });
});
