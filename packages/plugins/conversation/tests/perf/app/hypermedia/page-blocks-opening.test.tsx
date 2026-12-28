/**
 * A PAGE OF TEN DIAGRAMS COSTS ITS OPENING NOTHING (the speed half; the structural half is
 * `tests/unit/app/hypermedia/page-blocks-opening.test.tsx`). Every block is FAR from the screen, which is the page as it opens: with ten
 * blocks the page opens within a small bound of the same page with none, before (the blocks as code) and after (drawn when near). The
 * milliseconds are printed for the report (happy-dom, one process: this rig's number, not a browser's).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { type ReferenceSurface, ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { ProvidedProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { fixture, inShell } from '../../../unit/app/hypermedia/surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const mermaid = (n: number): string => [`${FENCE}mermaid`, 'flowchart TB', `  A${n} --> B${n}`, FENCE].join('\n');
const chart = (n: number): string =>
  [
    `${FENCE}fy-render`,
    'type: chart',
    `alt: Costs ${n}`,
    '---',
    `{kind: bar, x: [Mon, Tue], series: [{name: Cost, data: [${n + 1}, 3]}]}`,
    FENCE,
  ].join('\n');
const page = (blocks: number): string =>
  [
    '# A page',
    'Words before.',
    ...Array.from({ length: blocks }, (_, n) => (n % 2 === 0 ? mermaid(n) : chart(n))),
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

const open = async (blocks: number, illustrations = true) => {
  const surface: ReferenceSurface = fixture().surface;
  const tree = inShell(
    <ReferenceSurfaceProvider surface={surface}>
      <ProvidedProse text={page(blocks)} {...(illustrations ? { illustrations } : {})} />
    </ReferenceSurfaceProvider>,
  ) as ReactNode;
  const started = performance.now();
  const mounted = await mount(tree as never);
  await interact(() => Promise.resolve());
  await interact(() => new Promise<void>(resolve => setTimeout(resolve, 50)));
  return { ...mounted, ms: performance.now() - started };
};

describe('a page of blocks, opened with every block far from the screen', () => {
  it('starts no frame and draws no block at 0, 3 and 10 blocks, and prints the opening time', async () => {
    observing(false);
    const rows: string[] = [];
    const afterTimes: number[] = [];
    for (const [blocks, illustrations] of [
      [0, false],
      [3, false],
      [10, false],
      [0, true],
      [3, true],
      [10, true],
    ] as const) {
      const { container, unmount, ms } = await open(blocks, illustrations);
      expect(container.querySelectorAll('iframe').length).toBe(0);
      expect(container.querySelectorAll('canvas').length).toBe(0);
      expect(container.querySelectorAll('img[src^="data:image"]').length).toBe(0);
      if (illustrations) afterTimes.push(ms);
      rows.push(
        `${illustrations ? 'after ' : 'before'} ${String(blocks).padStart(2)} blocks: ${ms.toFixed(0)} ms, ${String(container.querySelectorAll('[data-fy-render-type]').length)} block shells, 0 frames`,
      );
      await unmount();
    }
    console.log(`page opening, blocks far:\n${rows.join('\n')}`);
    // A generous bound on this rig: ten blocks open within 400 ms of the same page with none (a frame or a library fetch each would not).
    expect(Math.max(...afterTimes) - Math.min(...afterTimes)).toBeLessThan(400);
  });
});
