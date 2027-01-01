/** How much of a text the row at its foot covers, written on the box both stand in: only while the row sticks, and gone with it. */
import { afterEach, expect, it } from 'bun:test';
import { useRef } from 'react';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import { useFootOver } from '../../../app/hooks/use-foot-over.ts';

ensureDom();
let mounted: Awaited<ReturnType<typeof mount>> | null = null;
const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
const Real = globalThis.ResizeObserver;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.ResizeObserver = Real;
  if (height !== undefined) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
});

function Foot({ there, sticks }: { readonly there: boolean; readonly sticks: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  useFootOver(row, there);
  return there ? <div ref={row} style={{ position: sticks ? 'sticky' : 'static', bottom: '-16px' }} /> : null;
}
const drawn = async (there: boolean, sticks: boolean) => {
  mounted = await mount(
    <article>
      <Foot sticks={sticks} there={there} />
    </article>,
  );
  const box = mounted.container.querySelector('article');
  return () => box?.style.getPropertyValue('--fy-foot-over');
};

it('is the height of the row over where it sticks, each time it changes, and nothing once the row is gone', async () => {
  let high = 62;
  let changed: (() => void) | undefined;
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => high });
  globalThis.ResizeObserver = class {
    constructor(hear: () => void) {
      changed = hear;
    }
    observe(): void {}
    disconnect(): void {
      changed = undefined;
    }
  } as unknown as typeof ResizeObserver;
  const over = await drawn(true, true);
  expect(over()).toBe('46px');
  high = 118;
  await interact(() => changed?.());
  expect(over()).toBe('102px');
  await mounted?.unmount();
  mounted = null;
  expect(over()).toBe('');
  expect(changed).toBeUndefined();
});

it('is nothing for a row that stands in the text, and for none', async () => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 62 });
  expect((await drawn(true, false))()).toBe('');
  await mounted?.unmount();
  expect((await drawn(false, true))()).toBe('');
});
