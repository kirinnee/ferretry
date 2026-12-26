import { afterEach, describe, expect, test } from 'bun:test';
import { interact, type Mounted, mount } from '@ferretry/app/testing';
import { useRef } from 'react';
import { startingComposerSize, useBoxTall } from '../../../../app/composer/composer-size.ts';

describe('the size of the message box', () => {
  test('a device that never chose starts Large on a phone and Compact on a computer', () => {
    expect(startingComposerSize(true)).toBe('large');
    expect(startingComposerSize(false)).toBe('compact');
  });
});

describe('a compact phone box with two lines', () => {
  let mounted: Mounted | null = null;
  // The DOM the suite runs in has its own ResizeObserver: put it back, never leave the next file without one.
  const original = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    if (original === undefined) Reflect.deleteProperty(globalThis, 'ResizeObserver');
    else Object.defineProperty(globalThis, 'ResizeObserver', original);
  });

  /**
   * A field STRETCHED to 88 px (a folded cover's two keys in a column), holding words whose height the test sets, and a ResizeObserver
   * that reports when told: only the words' height may decide.
   */
  const harness = () => {
    const state = { height: 24, notify: () => {} };
    class FakeObserver {
      constructor(callback: () => void) {
        state.notify = callback;
      }
      observe(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: FakeObserver });
    function Probe({ active, empty }: { readonly active: boolean; readonly empty: boolean }) {
      const form = useRef<HTMLFormElement | null>(null);
      const tall = useBoxTall(form, active, empty);
      return (
        <form data-tall={tall ? '' : undefined} ref={form}>
          <div
            className="fy-composer-input-layer"
            ref={node => {
              if (node !== null) node.getBoundingClientRect = () => ({ height: 88 }) as DOMRect;
            }}
          >
            <div className="fy-live-editor">
              <div
                ref={node => {
                  if (node !== null) node.getBoundingClientRect = () => ({ top: 0, bottom: state.height }) as DOMRect;
                }}
              />
            </div>
          </div>
        </form>
      );
    }
    return { state, Probe };
  };
  const tall = (mountedNow: Mounted): boolean =>
    mountedNow.container.querySelector('form')?.hasAttribute('data-tall') === true;

  test('takes the Large shape at two lines and keeps it until the draft is empty again', async () => {
    const { state, Probe } = harness();
    mounted = await mount(<Probe active empty={false} />);
    state.notify();
    expect(tall(mounted)).toBe(false);
    state.height = 48;
    await interact(() => state.notify());
    expect(tall(mounted)).toBe(true);
    // The wider field makes the text one line again: the box does not flip back under the thumb.
    state.height = 24;
    await interact(() => state.notify());
    expect(tall(mounted)).toBe(true);
    await mounted.render(<Probe active empty />);
    expect(tall(mounted)).toBe(false);
  });

  test('a stretched field with an empty box (a folded cover, keys in a column) is not tall', async () => {
    const { state, Probe } = harness();
    state.height = 24;
    mounted = await mount(<Probe active empty />);
    await interact(() => state.notify());
    expect(tall(mounted)).toBe(false);
  });

  test('a Large box, or a computer, is never "tall"', async () => {
    const { state, Probe } = harness();
    state.height = 90;
    mounted = await mount(<Probe active={false} empty={false} />);
    state.notify();
    expect(tall(mounted)).toBe(false);
  });
});
