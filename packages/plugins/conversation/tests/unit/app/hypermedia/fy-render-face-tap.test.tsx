/**
 * A look (a face file in an `html` block) on a slow line: the chat shows one button instead of its preview, and a person cannot
 * know a look waits there. The words say so, in the button and in its aria-label; every other block keeps its old words.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { ensureDom, interact, mount, must } from '@ferretry/app/testing';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
import type { ReactNode } from 'react';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { fyRenderFences } from '../../../../app/render/fences.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

ensureDom();

const FENCE = '`'.repeat(3);
const block = (...body: readonly string[]): string => [`${FENCE}fy-render`, ...body, FENCE].join('\n');

const FACE = block(
  'type: html',
  'alt: A garden look',
  '---',
  '<!-- fy face 1 -->',
  '<title>Garden</title>',
  '<script type="fy/face">face(() => "<main></main>")</script>',
);
const PLAIN = block('type: html', 'alt: An agenda', '---', '<button id="t">Day 2</button>');
const SQUARE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
const PICTURE = block('type: svg', 'alt: A square', '---', SQUARE);

class OnScreen {
  constructor(readonly callback: IntersectionObserverCallback) {}
  observe(target: Element): void {
    this.callback([{ isIntersecting: true, target } as unknown as IntersectionObserverEntry], this as never);
  }
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}
const realObserver = globalThis.IntersectionObserver;
let withdraw: () => void = () => undefined;
beforeAll(() => {
  globalThis.IntersectionObserver = OnScreen as unknown as typeof IntersectionObserver;
});
afterAll(() => {
  globalThis.IntersectionObserver = realObserver;
});
afterEach(() => withdraw());

const slowLine = (): void => {
  withdraw = publishLinkMode({ linkMode: () => 'saver', subscribe: () => () => undefined });
};

const draw = async (text: string) => {
  const f = fixture();
  const surface = { ...f.surface, fences: fyRenderFences({}) };
  const tree = inShell(
    <ReferenceSurfaceProvider surface={surface}>
      <HypermediaProse text={text} />
    </ReferenceSurfaceProvider>,
  ) as ReactNode;
  const mounted = await mount(tree as never);
  await interact(() => Promise.resolve());
  return mounted;
};

describe('a look on a slow line says what waits', () => {
  it('a face block says "A look for the app. Tap to load its preview." in the button and its aria-label', async () => {
    slowLine();
    const { container, unmount } = await draw(FACE);
    const button = must(container.querySelector('[data-tap-to-load]'), 'the placeholder');
    expect(button.textContent).toBe('A look for the app. Tap to load its preview.');
    expect(button.getAttribute('aria-label')).toBe('A look for the app. Tap to load its preview.');
    await unmount();
  });

  it('every other block keeps its old words', async () => {
    slowLine();
    for (const text of [PLAIN, PICTURE]) {
      const { container, unmount } = await draw(text);
      const button = must(container.querySelector('[data-tap-to-load]'), 'the placeholder');
      expect(button.textContent).toBe('Tap to load');
      expect(button.getAttribute('aria-label')).toBe('Tap to load illustration');
      await unmount();
    }
  });
});
