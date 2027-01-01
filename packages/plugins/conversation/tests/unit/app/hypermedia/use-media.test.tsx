/**
 * WHO IS ASKED FOR A FILE A TEXT SHOWS: the surface's own reader and nobody else, only for a file of the ferret's, and never for a text of strangers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { type ReferenceMedia, type ReferenceMediaFile, ReferenceSurfaceProvider } from '@ferretry/app';
import { ensureDom, interact, mount, settleUntil } from '@ferretry/app/testing';
import { heldFerretMedia } from '@ferretry/core-ferrets/contract';
import { HypermediaDocument, type HypermediaProseProps } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import type { LoadMedia } from 'durian-markdown/react/strict';
import { useMedia } from '../../../../app/hypermedia/use-media.ts';
import { mediaAddress } from '../../../../contract/media-addresses.ts';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
// The page of the tests brings a screen of its own with the first mount: it is made before this one is put in its place.
ensureDom();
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

/** What a page hands Durian for the files of a text. */
const loaded = async (media: ReferenceMedia): Promise<LoadMedia> => {
  let loader: LoadMedia | undefined;
  const Take = () => {
    loader = useMedia(false);
    return null;
  };
  const { unmount } = await mount(
    <ReferenceSurfaceProvider surface={{ media }}>
      <Take />
    </ReferenceSurfaceProvider>,
  );
  await unmount();
  if (loader === undefined) throw new Error('nothing was handed over');
  return loader;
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

describe('a film', () => {
  it('in pieces is refused before its list is read: each piece may be an address of the web', async () => {
    const { asked, media } = reader();
    const loader = await loaded(media);
    const signal = new AbortController().signal;
    const ask = { url: 'media:film.m3u8', kind: 'video', part: 'video', maxBytes: 9, signal } as const;
    expect(await loader({ ...ask, role: 'stream' })).toEqual({
      refused: 'a film in pieces (.m3u8) is not played here: give the whole file',
    });
    expect(asked).toEqual([]);
    expect(await loader({ ...ask, url: 'media:film.mp4', role: 'source' })).toHaveProperty('bytes');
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
  /** The machine's answer to the one file route: a refusal by its number, or what it says of the file. */
  const says = async (answer: number | object, folder: 'media' | 'workspace' = 'media') => {
    const client = {
      call: async () => {
        if (typeof answer === 'number') throw Object.assign(new Error('refused'), { status: answer });
        return answer;
      },
    };
    return await heldFerretMedia(client as never, 'f1', '/work').read(
      { folder, path: 'bed.png' },
      new AbortController().signal,
    );
  };

  it('is one short sentence for each reason, with the rule where there is one', async () => {
    expect(await says(404)).toEqual({ refused: "bed.png was not found in this ferret's media folder" });
    expect(await says(403, 'workspace')).toEqual({ refused: "this device may not read this ferret's folder" });
    expect(await says({ ignored: true, rule: 'Git ignores it' })).toEqual({
      refused: 'bed.png is not served: Git ignores it',
    });
    expect(await says({ denied: true })).toEqual({ refused: 'bed.png is not served' });
    expect(await says(413)).toEqual({ refused: 'bed.png is too large to show' });
    expect(await says(503)).toEqual({ refused: "this ferret's media folder could not be read just now" });
    const bytes = new Uint8Array([7]);
    expect(await says({ base64: btoa('\u0007') })).toEqual({ bytes });
  });
});
