/**
 * WHO IS ASKED FOR A FILE A TEXT SHOWS: the surface's own reader and nobody else, only for a file of the ferret's, and never for a text of strangers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { type ReferenceMedia, type ReferenceMediaFile, ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import { ferretMedia } from '../../../../app/chat/ferret-media.ts';
import { HypermediaDocument, type HypermediaProseProps } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import type { FyRenderWorkspaceRead } from '../../../../app/render/fy-render.ts';
import { mediaAddress } from '../../../../contract/media-addresses.ts';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const real = globalThis.IntersectionObserver;
beforeAll(() => {
  // A picture asks for its file when it comes near the screen: here everything is near.
  globalThis.IntersectionObserver = class {
    readonly #tell: IntersectionObserverCallback;
    constructor(tell: IntersectionObserverCallback) {
      this.#tell = tell;
    }
    observe(): void {
      this.#tell([{ isIntersecting: true } as IntersectionObserverEntry], this as never);
    }
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver;
});
afterAll(() => {
  globalThis.IntersectionObserver = real;
});

const show = async (text: string, media?: ReferenceMedia, more: Partial<HypermediaProseProps> = {}) => {
  const surface = { ...fixture().surface, ...(media === undefined ? {} : { media }) };
  const mounted = await mount(
    inShell(
      <ReferenceSurfaceProvider surface={surface}>
        <HypermediaDocument text={text} {...more} />
      </ReferenceSurfaceProvider>,
    ) as never,
  );
  await settleUntil(() => mounted.container.querySelector('.dh-doc') !== null, 'the text', interact);
  await interact(() => Bun.sleep(0));
  return mounted;
};

/** A reader that has every file, and what it was asked for. */
const reader = () => {
  const asked: ReferenceMediaFile[] = [];
  const media: ReferenceMedia = {
    read: async file => {
      asked.push(file);
      return { bytes: new Uint8Array([1, 2, 3]) };
    },
  };
  return { asked, media };
};

describe('a picture in a text', () => {
  it('of the ferret’s own is read by the surface and drawn from its bytes', async () => {
    const { asked, media } = reader();
    const { container, unmount } = await show('![The bed](media:bed.png)\n\n![The shed](@shots/shed.png)', media);
    await settleUntil(() => container.querySelectorAll('.dh-doc img').length === 2, 'the pictures', interact);
    expect(asked).toEqual([
      { folder: 'media', path: 'bed.png' },
      { folder: 'workspace', path: 'shots/shed.png' },
    ]);
    for (const picture of container.querySelectorAll('.dh-doc img'))
      expect(picture.getAttribute('src')).toMatch(/^blob:/u);
    await unmount();
  });

  it('of the web, and one that leaves the folder, is its words: nobody is asked', async () => {
    const { asked, media } = reader();
    const { container, unmount } = await show(
      '![A pixel](https://example.com/p.png)\n\n![Out](media:../p.png)\n\n![Root](media:/etc/p.png)',
      media,
    );
    expect(asked).toEqual([]);
    expect(container.querySelector('.dh-doc img')).toBeNull();
    for (const words of ['A pixel', 'Out', 'Root']) expect(container.textContent).toContain(words);
    await unmount();
  });

  it('is its words and the reason where the page has no reader', async () => {
    const { container, unmount } = await show('![The bed](media:bed.png)');
    await settleUntil(() => container.querySelector('.dh-img-off')?.hasAttribute('title') === true, 'why', interact);
    expect(container.querySelector('.dh-img-off')?.textContent).toBe('The bed');
    expect(container.querySelector('.dh-img-off')?.getAttribute('title')).toBe(
      "this page cannot read a ferret's files",
    );
    await unmount();
  });

  it('in a text of strangers asks nothing, even where the surface has a reader', async () => {
    const { asked, media } = reader();
    const text = `![The bed](media:bed.png)\n\n${FENCE}gallery title="Beds"\n![One](@one.png)\n${FENCE}`;
    const { container, unmount } = await show(text, media, { strangers: { standIn: null } as never });
    await settleUntil(() => container.querySelector('.dh-img-off')?.hasAttribute('title') === true, 'why', interact);
    expect(asked).toEqual([]);
    expect(container.querySelector('.dh-doc img')).toBeNull();
    await unmount();
  });
});

describe('the address of a file', () => {
  it('names a folder and a path, or no file', () => {
    expect(mediaAddress(' media:a/b.png ')).toEqual({ folder: 'media', path: 'a/b.png' });
    expect(mediaAddress('@./a.png')).toEqual({ folder: 'workspace', path: './a.png' });
    for (const none of [
      'media:',
      'media:a/../b',
      'media:a//b',
      'media:a\\b',
      '@',
      'a.png',
      'https://example.com/a.png',
    ])
      expect(mediaAddress(none)).toBeNull();
  });
});

describe('what the chat’s reader says of a file it does not show', () => {
  const says = async (answer: FyRenderWorkspaceRead, folder: 'media' | 'workspace' = 'media') =>
    await ferretMedia(async () => answer).read({ folder, path: 'bed.png' }, new AbortController().signal);

  it('is one short sentence for each reason, with the rule where there is one', async () => {
    expect(await says({ ok: false, reason: 'missing' })).toEqual({
      refused: "bed.png was not found in this ferret's media folder",
    });
    expect(await says({ ok: false, reason: 'denied' }, 'workspace')).toEqual({
      refused: "this device may not read this ferret's folder",
    });
    expect(await says({ ok: false, reason: 'not-served', rule: 'Git ignores it' })).toEqual({
      refused: 'bed.png is not served: Git ignores it',
    });
    expect(await says({ ok: false, reason: 'not-served' })).toEqual({ refused: 'bed.png is not served' });
    expect(await says({ ok: false, reason: 'too-large' })).toEqual({ refused: 'bed.png is too large to show' });
    expect(await says({ ok: false, reason: 'unavailable' })).toEqual({
      refused: "this ferret's media folder could not be read just now",
    });
    const bytes = new Uint8Array([7]);
    expect(await says({ ok: true, bytes })).toEqual({ bytes });
  });
});
