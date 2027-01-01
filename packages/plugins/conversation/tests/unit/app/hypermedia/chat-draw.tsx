/**
 * A chat's message, drawn: the REAL `HypermediaProse` in a real DOM (happy-dom), its parts read and its late pieces come. Nothing reads a network or a
 * real home. Call {@link installFrameDom} once at the top of a test file that draws an interactive part.
 */
import { afterAll, beforeAll } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { ensureDom, interact, mount, settleUntil } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { HypermediaProse, type HypermediaProseProps } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

/** A part runs only once it is near the screen, and happy-dom has no layout to say so. */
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

/** A frame points itself at the shell once; the address is kept from happy-dom, which would try to load it. */
export function keepFrameAddress(): void {
  ensureDom();
  const frameSrc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
  beforeAll(() => {
    Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
      configurable: true,
      get: () => '',
      set: () => undefined,
    });
  });
  afterAll(() => {
    if (frameSrc !== undefined) Object.defineProperty(HTMLIFrameElement.prototype, 'src', frameSrc);
  });
}

export function installFrameDom(): void {
  keepFrameAddress();
  const realObserver = globalThis.IntersectionObserver;
  beforeAll(() => {
    globalThis.IntersectionObserver = OnScreen as unknown as typeof IntersectionObserver;
  });
  afterAll(() => {
    globalThis.IntersectionObserver = realObserver;
  });
}

export const FENCE = '`'.repeat(3);

/** Drawn as the chat draws it, unless `more` says it is another kind of text. */
export const draw = async (text: string, more: Omit<HypermediaProseProps, 'text'> = {}) => {
  const mounted = await mount(
    inShell(
      <ReferenceSurfaceProvider surface={fixture().surface}>
        <HypermediaProse by="ferret" text={text} {...more} />
      </ReferenceSurfaceProvider>,
    ) as ReactNode as never,
  );
  await settleUntil(() => mounted.container.querySelector('.dh-doc') !== null, 'the text is read', interact);
  await settleUntil(() => mounted.container.querySelector('.fy-hm-later') === null, 'its late pieces', interact);
  return mounted;
};

/** What runs in a drawn text, and whether anything in it is an error. */
export const running = async (text: string, more: Omit<HypermediaProseProps, 'text'> = {}) => {
  const { container, unmount } = await draw(text, more);
  const found = {
    frames: container.querySelectorAll('iframe').length,
    errors: container.querySelectorAll('.dh-error, [data-dh-missing]').length,
  };
  await unmount();
  return found;
};
