/**
 * A PAGE OF TEN DRAWINGS DRAWS ALL TEN when it opens, near the screen or far from it: nothing of ours holds a part of Durian Markdown back. Here
 * every one is FAR from the screen (an observer that reports nothing near).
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
/** An observer that says every element is far. */
const FAR = class {
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(target: Element): void {
    const entry = { isIntersecting: false, target, intersectionRatio: 0 } as unknown as IntersectionObserverEntry;
    queueMicrotask(() => this.callback([entry], this as never));
  }
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
} as never;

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
  it('draws all of 0, 3 and 10 drawings', async () => {
    globalThis.IntersectionObserver = FAR;
    for (const blocks of [0, 3, 10]) {
      const { container, unmount } = await open(blocks);
      const drawn = (): number => container.querySelectorAll('.part-state, .part-chart').length;
      const laidOut = (): number => container.querySelectorAll('.scn svg, .chart-svg').length;
      await settleUntil(() => drawn() === blocks && laidOut() >= blocks, 'every drawing', interact);
      expect(container.textContent).toContain('Words after.');
      await unmount();
    }
  });
});
