/** The box that scrolls knows how much of it lies under the head, also when a press shows the whole title. */
import { afterEach, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { useRef } from 'react';
import { useHeadOver } from '../../../app/hooks/use-head-over.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

function Head() {
  const head = useRef<HTMLElement>(null);
  useHeadOver(head);
  return <header ref={head}>The garden</header>;
}

it('writes the height of the head on the box it stands in, each time it changes', async () => {
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const Real = globalThis.ResizeObserver;
  let high = 49;
  let changed: (() => void) | undefined;
  let watched = 0;
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => high });
  globalThis.ResizeObserver = class {
    constructor(hear: () => void) {
      changed = hear;
    }
    observe(): void {
      watched += 1;
    }
    disconnect(): void {
      watched = 0;
    }
  } as unknown as typeof ResizeObserver;
  try {
    mounted = await mount(
      <article>
        <Head />
      </article>,
    );
    const over = () => mounted?.container.querySelector('article')?.style.getPropertyValue('--fy-head-over');
    expect(over()).toBe('49px');
    high = 96;
    await interact(() => changed?.());
    expect(over()).toBe('96px');
    // The head and the box: that one grows and shrinks with the answers under it.
    expect(mounted.container.querySelector('article')?.style.getPropertyValue('--fy-box-h')).toMatch(/^\d+px$/u);
    expect(watched).toBe(2);
    await mounted.unmount();
    mounted = null;
    expect(watched).toBe(0);
  } finally {
    globalThis.ResizeObserver = Real;
    if (height !== undefined) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
  }
});
