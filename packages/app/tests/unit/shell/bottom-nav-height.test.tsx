/**
 * THE PHONE'S BOTTOM BAR TELLS THE PAGE HOW TALL IT IS (`--bottom-nav-h`), so a fixed surface (core's action toast) can sit above the bar
 * AND the bar of keys over it, never on either. Layout is not computed by happy-dom: the bar's height is faked per element.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test';
import { useRef } from 'react';
import { useBottomNavHeight } from '../../../src/shell/bottom-nav-height.ts';
import { interact, type Mounted, mount } from '../../support/dom.ts';

const originals = { ResizeObserver: globalThis.ResizeObserver };
let mounted: Mounted | undefined;

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  globalThis.ResizeObserver = originals.ResizeObserver;
  document.documentElement.style.removeProperty('--bottom-nav-h');
});

const height = (): string => document.documentElement.style.getPropertyValue('--bottom-nav-h');

function Bar() {
  const ref = useRef<HTMLElement>(null);
  useBottomNavHeight(ref);
  return <nav ref={ref} data-bar="" />;
}

const fake = (px: { value: number }): void => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => px.value });
};

describe('useBottomNavHeight', () => {
  it('publishes the bar height, follows a resize and removes it with the bar', async () => {
    const px = { value: 64 };
    fake(px);
    let callback: (() => void) | undefined;
    const disconnect = mock(() => {});
    globalThis.ResizeObserver = class {
      constructor(next: () => void) {
        callback = next;
      }
      observe() {}
      disconnect = disconnect;
      unobserve() {}
    } as unknown as typeof ResizeObserver;

    mounted = await mount(<Bar />);
    expect(height()).toBe('64px');
    px.value = 98;
    await interact(() => callback?.());
    expect(height()).toBe('98px');

    await mounted.unmount();
    mounted = undefined;
    expect(height()).toBe('');
    expect(disconnect).toHaveBeenCalledTimes(1);
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight;
  });

  it('measures once where there is no ResizeObserver', async () => {
    fake({ value: 60 });
    globalThis.ResizeObserver = undefined as unknown as typeof ResizeObserver;
    mounted = await mount(<Bar />);
    expect(height()).toBe('60px');
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight;
  });
});
