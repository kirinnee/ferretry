import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SelectBox } from '../../../src/ui/select-box.tsx';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';

/**
 * L89a, the unit way: a one-row list must move under the button the moment the filter narrows it, without waiting for a
 * ResizeObserver callback (CI's chromium left the popover above the button with room below). happy-dom has no layout, so
 * the geometry is stated here: an 800-high window, the button at 620-659, rows 40 high, a 320 cap, and a ResizeObserver
 * that never fires.
 */
const WINDOW = { width: 1280, height: 800 };
const BUTTON = { top: 620, bottom: 659 };
const ROW = 40;

const options = Array.from({ length: 60 }, (_, index) => ({ value: `o${index}`, label: `Option ${index}` }));

// `getBoundingClientRect` is inherited from Element.prototype, so it is put back by DELETING the own property this file
// adds: assigning the inherited function back would leave an own copy on HTMLElement.prototype that shadows any later
// file's Element.prototype stub in the same process.
const originals = {
  rect: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'getBoundingClientRect'),
  observer: globalThis.ResizeObserver,
};

const rectOf = (top: number, height: number, left = 100, width = 240): DOMRect =>
  ({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top }) as DOMRect;

describe('SelectBox placement', () => {
  let mounted: Mounted | undefined;

  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: WINDOW.width });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: WINDOW.height });
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      if (this.hasAttribute('data-select-box')) return rectOf(BUTTON.top, BUTTON.bottom - BUTTON.top);
      if (this.hasAttribute('data-select-popover')) {
        const rows = this.querySelectorAll('[role="option"]').length;
        const search = this.querySelector('input') === null ? 0 : ROW;
        const top = Number.parseFloat(this.style.top);
        return rectOf(Number.isNaN(top) ? 0 : top, Math.min(320, search + rows * ROW));
      }
      return rectOf(0, 0);
    };
  });

  afterEach(async () => {
    await mounted?.unmount();
    mounted = undefined;
    if (originals.rect === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect');
    else Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', originals.rect);
    globalThis.ResizeObserver = originals.observer;
    Reflect.deleteProperty(document.documentElement, 'clientWidth');
    Reflect.deleteProperty(document.documentElement, 'clientHeight');
  });

  it('should move the popover under the button when a filter leaves one row, with no resize callback (L89a)', async () => {
    mounted = await mount(<SelectBox label="Agent" onChange={() => {}} options={options} value="" />);
    const trigger = must(mounted.container.querySelector<HTMLElement>('[role="combobox"]'), 'the button');
    await interact(() => trigger.click());
    const popover = must(document.querySelector<HTMLElement>('[data-select-popover]'), 'the popover');
    expect(popover.style.bottom, 'the long list opens above the button').not.toBe('');
    expect(popover.style.top).toBe('');

    const field = must(popover.querySelector<HTMLInputElement>('input'), 'the search field');
    await interact(() => {
      const set = must(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set, 'the value setter');
      set.call(field, 'Option 59');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.querySelectorAll('[role="option"]').length).toBe(1);
    expect(popover.style.top, 'the one-row list sits under the button').not.toBe('');
    expect(Number.parseFloat(popover.style.top)).toBeGreaterThanOrEqual(BUTTON.bottom);
    expect(popover.style.bottom).toBe('');
  });
});
