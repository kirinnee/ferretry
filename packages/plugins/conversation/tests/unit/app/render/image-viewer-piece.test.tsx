/**
 * THE PICTURE VIEWER IS NOT IN A CHAT'S FIRST LOAD (`image-viewer-piece.ts`): a picture on screen fetches it ahead, a tap shows it
 * with no wait, and a viewer that cannot be fetched leaves the chat and the picture where they are, with one small line.
 */
import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { useEffect, useState } from 'react';
import { renderToString } from 'react-dom/server';
import type { ImageViewerProps } from '@ferretry/app/ui';
import { LazyImageViewer, prefetchImageViewer } from '../../../../app/image-viewer-piece.ts';
import { pageClock } from '../../../support/app/page-clock.ts';

const clock = pageClock();
const restores: (() => void)[] = [];

beforeAll(async () => {
  await (await mount(<div />)).unmount();
});
afterEach(() => {
  while (restores.length > 0) restores.pop()?.();
});

const FakeViewer = ({ images, onClose }: ImageViewerProps) => (
  <div data-testid="image-viewer">
    {images[0]?.alt}
    <button onClick={onClose} type="button">
      close viewer
    </button>
  </div>
);

/** A picture that opens the viewer as an attached one does (`attachment-gallery.tsx`): fetched ahead as it appears, drawn from the press on. */
function Picture() {
  const [open, setOpen] = useState(false);
  useEffect(prefetchImageViewer, []);
  const image = { key: 'a', src: 'data:image/png;base64,AAAA', failed: false, alt: 'A red square', filename: 'a.png' };
  return (
    <>
      <button data-picture="" onClick={() => setOpen(true)} type="button">
        <img alt={image.alt} src={image.src} />
      </button>
      {open ? (
        <LazyImageViewer images={[image]} index={0} onClose={() => setOpen(false)} onIndexChange={() => {}} />
      ) : null}
    </>
  );
}

describe('the picture viewer, fetched when a picture is on screen', () => {
  it('is fetched as the picture appears, before any tap, and a tap then shows it', async () => {
    let fetched = 0;
    restores.push(
      LazyImageViewer.swapLoader(async () => {
        fetched += 1;
        return { default: FakeViewer };
      }),
    );
    const view = await mount(<Picture />);
    await clock.wait(5);
    expect(fetched).toBe(1);
    expect(view.container.querySelector('[data-testid="image-viewer"]')).toBeNull();
    await interact(() => (view.container.querySelector('[data-picture]') as HTMLElement).click());
    await clock.wait(5);
    expect(view.container.querySelector('[data-testid="image-viewer"]')?.textContent).toContain('A red square');
    await view.unmount();
  });

  it('says it is opening when the tap comes before the viewer is here (a slow connection), then opens', async () => {
    const slow = Promise.withResolvers<{ default: typeof FakeViewer }>();
    restores.push(LazyImageViewer.swapLoader(() => slow.promise));
    const view = await mount(<Picture />);
    await clock.wait(5);
    const opening = () => document.querySelector('[data-picture-opening]');
    expect(opening()).toBeNull();
    const before = view.container.innerHTML;
    await interact(() => (view.container.querySelector('[data-picture]') as HTMLElement).click());
    await clock.wait(5);
    expect(opening()?.textContent).toContain('Opening the picture…');
    // Over the page, never in the chat's flow: what stands around the picture does not move for the wait.
    expect(view.container.innerHTML).toBe(before);
    expect(view.container.querySelector('img')).not.toBeNull();
    await interact(() => slow.resolve({ default: FakeViewer }));
    await clock.wait(400);
    expect(view.container.querySelector('[data-testid="image-viewer"]')?.textContent).toContain('A red square');
    expect(opening()).toBeNull();
    await view.unmount();
  });

  it('says so in one small line when it cannot be fetched, and the picture stays', async () => {
    restores.push(LazyImageViewer.swapLoader(() => Promise.reject(new Error('offline'))));
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      const view = await mount(<Picture />);
      await clock.wait(5);
      await interact(() => (view.container.querySelector('[data-picture]') as HTMLElement).click());
      await clock.wait(5);
      expect(view.container.querySelector('[data-lazy-piece-failed]')?.textContent).toContain(
        'Could not load the picture viewer',
      );
      expect(view.container.querySelector('img')).not.toBeNull();
      await view.unmount();
    } finally {
      console.warn = warn;
    }
  });

  it('closes its failure line with Dismiss, which closes the viewer and leaves the picture', async () => {
    restores.push(LazyImageViewer.swapLoader(() => Promise.reject(new Error('offline'))));
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      const view = await mount(<Picture />);
      await clock.wait(5);
      await interact(() => (view.container.querySelector('[data-picture]') as HTMLElement).click());
      await clock.wait(5);
      const dismiss = [...view.container.querySelectorAll('[data-lazy-piece-failed] button')].find(
        button => button.textContent === 'Dismiss',
      );
      expect(dismiss).toBeDefined();
      await interact(() => (dismiss as HTMLElement).click());
      await clock.wait(5);
      expect(view.container.querySelector('[data-lazy-piece-failed]')).toBeNull();
      expect(view.container.querySelector('img')).not.toBeNull();
      await view.unmount();
    } finally {
      console.warn = warn;
    }
  });

  it('is drawn at once, with no wait for a retry, once it has been fetched ahead', async () => {
    restores.push(LazyImageViewer.swapLoader(async () => ({ default: FakeViewer })));
    const props: ImageViewerProps = {
      images: [{ key: 'a', src: 'data:image/png;base64,AAAA', failed: false, alt: 'A red square', filename: 'a.png' }],
      index: 0,
      onIndexChange: () => undefined,
      onClose: () => undefined,
    };
    // Fetched ahead and never drawn before: the first draw of the viewer already holds it. A `React.lazy` that had only been fetched would
    // still stand behind its fallback here (React retries it a moment later), which is the wait a tap must not have.
    prefetchImageViewer();
    await clock.wait(5);
    expect(renderToString(<LazyImageViewer {...props} />)).toContain('data-testid="image-viewer"');
  });
});
