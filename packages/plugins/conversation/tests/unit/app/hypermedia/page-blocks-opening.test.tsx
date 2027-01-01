/**
 * A PAGE OF TEN DRAWINGS COSTS ITS OPENING NOTHING: a drawing is laid out only when it comes near the screen, so none of them has started when the page is first
 * shown. Here every one is FAR from the screen (an observer that reports nothing near), which is the page as it opens; the same page with its
 * drawings near is the other half: they draw.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { type ReferenceSurface, ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { ProvidedProse } from '../../../../app/hypermedia/provided-prose.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const diagram = (n: number): string =>
  [`${FENCE}state title="Gate ${n}"`, '[start] -> shut', `shut -> open "turn ${n}"`, FENCE].join('\n');
const chart = (n: number): string =>
  [
    `${FENCE}chart`,
    'kind: bar',
    `title: Costs ${n}`,
    'x: [Mon, Tue]',
    'series:',
    `  - { name: Cost, data: [${n + 1}, 3] }`,
    FENCE,
  ].join('\n');
const page = (blocks: number): string =>
  [
    '# A page',
    'Words before.',
    ...Array.from({ length: blocks }, (_, n) => (n % 2 === 0 ? diagram(n) : chart(n))),
    'Words after.',
  ].join('\n\n');

const original = globalThis.IntersectionObserver;
afterEach(() => {
  globalThis.IntersectionObserver = original as never;
});
/** An observer that says every element is far (`near: false`) or on screen. */
const observing = (near: boolean): void => {
  globalThis.IntersectionObserver = class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element): void {
      const entry = {
        isIntersecting: near,
        target,
        intersectionRatio: near ? 1 : 0,
      } as unknown as IntersectionObserverEntry;
      queueMicrotask(() => this.callback([entry], this as never));
    }
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  } as never;
};

/** What a drawing has once it is laid out. */
const LAID_OUT = '.scn svg, .chart-svg, canvas';

const open = async (blocks: number) => {
  const surface: ReferenceSurface = fixture().surface;
  const tree = inShell(
    <ReferenceSurfaceProvider surface={surface}>
      <ProvidedProse text={page(blocks)} />
    </ReferenceSurfaceProvider>,
  ) as ReactNode;
  const mounted = await mount(tree as never);
  await interact(() => Promise.resolve());
  await interact(() => new Promise<void>(resolve => setTimeout(resolve, 50)));
  return mounted;
};

describe('a page of blocks, opened with every block far from the screen', () => {
  it('lays out none of 0, 3 and 10 drawings', async () => {
    observing(false);
    for (const blocks of [0, 3, 10]) {
      const { container, unmount } = await open(blocks);
      expect(container.querySelectorAll('iframe').length).toBe(0);
      expect(container.querySelectorAll(LAID_OUT).length).toBe(0);
      expect(container.textContent).toContain('Words after.');
      await unmount();
    }
  });

  it('draws them once they are near (the other half of the claim)', async () => {
    observing(true);
    const { container, unmount } = await open(2);
    await settleUntil(
      () => container.querySelector('.chart-svg') !== null && container.querySelector('.scn svg') !== null,
      'the diagram and the chart',
      interact,
    );
    await unmount();
  });
});
