import { describe, expect, it } from 'bun:test';
import {
  AttachmentGalleryProvider,
  isImageAttachment,
  TranscriptAttachmentGallery,
} from '../../../../app/composer/attachment-gallery.tsx';
import type { AttachmentBlobUrlPort } from '../../../../app/composer/attachment-blob-cache.ts';
import type { StoredTranscriptAttachment, TranscriptImage } from '../../../../app/composer/attachments.ts';
import { interact, mount, must, pressKey } from '@ferretry/app/testing';
import { ensureDom } from '@ferretry/app/testing';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { closeFileViewer, fileViewerTarget } from '../../../../app/files/file-viewer-store.ts';
import { forgetFileLists } from '../../../../app/files/stored-file-lookup.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';

ensureDom();

const daemon = daemonConnection('gallery-daemon');

const attachment = (overrides: Partial<StoredTranscriptAttachment> = {}): StoredTranscriptAttachment => ({
  kind: 'attachment',
  ferretId: 'gallery-session',
  attachmentId: 'att-1',
  filename: 'diagram.png',
  mime: 'image/png',
  size: 2_048,
  ...overrides,
});

/** Object URLs a test can count, so nothing depends on the DOM's own allocator. */
const countingUrls = (): AttachmentBlobUrlPort & { created: string[]; revoked: string[] } => {
  const created: string[] = [];
  const revoked: string[] = [];
  let next = 0;
  return {
    created,
    revoked,
    create: () => {
      next += 1;
      const url = `blob:gallery/${next}`;
      created.push(url);
      return url;
    },
    revoke: url => {
      revoked.push(url);
    },
  };
};

/**
 * An IntersectionObserver that reports the element as visible the instant it
 * is observed. happy-dom has no layout, so the real one never intersects and
 * every lazy attachment would sit at "loading" forever.
 */
const withVisibleObserver = (): (() => void) => {
  const original = globalThis.IntersectionObserver;
  class Immediate {
    readonly #notify: (entries: readonly { isIntersecting: boolean }[]) => void;
    constructor(notify: (entries: readonly { isIntersecting: boolean }[]) => void) {
      this.#notify = notify;
    }
    observe(): void {
      this.#notify([{ isIntersecting: true }]);
    }
    disconnect(): void {}
  }
  globalThis.IntersectionObserver = Immediate as unknown as typeof IntersectionObserver;
  return () => {
    globalThis.IntersectionObserver = original;
  };
};

/** An observer that never intersects, so the pre-load surfaces stay on screen. */
const withBlindObserver = (): (() => void) => {
  const original = globalThis.IntersectionObserver;
  class Blind {
    observe(): void {}
    disconnect(): void {}
  }
  globalThis.IntersectionObserver = Blind as unknown as typeof IntersectionObserver;
  return () => {
    globalThis.IntersectionObserver = original;
  };
};

const byLabel = (container: HTMLElement, label: string): HTMLElement =>
  must(container.querySelector<HTMLElement>(`[aria-label="${label}"]`), `an element labelled ${label}`);

describe('image attachment detection', () => {
  it('accepts an inline image, a declared image mime, and an image-looking name', () => {
    expect(isImageAttachment({ kind: 'inline', src: 'data:image/png;base64,AA', alt: 'chart' })).toBe(true);
    expect(isImageAttachment(attachment({ mime: 'image/webp' }))).toBe(true);
    expect(isImageAttachment(attachment({ mime: undefined, filename: 'shot.JPEG' }))).toBe(true);
  });

  it('rejects a document, including one whose name only looks like a document', () => {
    expect(isImageAttachment(attachment({ mime: 'application/pdf', filename: 'spec.pdf' }))).toBe(false);
    expect(isImageAttachment(attachment({ mime: undefined, filename: 'notes.txt' }))).toBe(false);
  });
});

describe('the attachment gallery', () => {
  it('renders nothing at all when there is nothing attached', async () => {
    const view = await mount(<TranscriptAttachmentGallery daemon={daemon} images={[]} />);
    expect(view.container.textContent).toBe('');
    await view.unmount();
  });

  it('holds back past the initial limit and counts the remainder', async () => {
    const restore = withBlindObserver();
    const images: TranscriptImage[] = [
      attachment({ attachmentId: 'a', filename: 'one.pdf', mime: 'application/pdf' }),
      attachment({ attachmentId: 'b', filename: 'two.pdf', mime: 'application/pdf' }),
      attachment({ attachmentId: 'c', filename: 'three.pdf', mime: 'application/pdf' }),
    ];
    try {
      const view = await mount(
        <TranscriptAttachmentGallery daemon={daemon} images={images} initialLimit={1} className="mt-2" />,
      );
      expect(view.container.textContent).toContain('one.pdf');
      expect(view.container.textContent).not.toContain('two.pdf');
      expect(view.container.textContent).toContain('Show 2 more attachments');
      await interact(() => {
        must(
          [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(button =>
            button.textContent?.startsWith('Show'),
          ),
          'the show-more button',
        ).click();
      });
      expect(view.container.textContent).toContain('three.pdf');
      expect(view.container.textContent).not.toContain('Show 2 more');
      await view.unmount();
    } finally {
      restore();
    }
  });

  it('says "attachment" in the singular when exactly one is held back', async () => {
    const restore = withBlindObserver();
    try {
      const view = await mount(
        <TranscriptAttachmentGallery
          daemon={daemon}
          images={[
            attachment({ attachmentId: 'a', filename: 'one.pdf', mime: 'application/pdf' }),
            attachment({ attachmentId: 'b', filename: 'two.pdf', mime: 'application/pdf' }),
          ]}
          initialLimit={1}
        />,
      );
      expect(view.container.textContent).toContain('Show 1 more attachment');
      expect(view.container.textContent).not.toContain('attachments');
      await view.unmount();
    } finally {
      restore();
    }
  });

  it('keeps repeated attachments distinct without keying on array position', async () => {
    const restore = withBlindObserver();
    try {
      const repeated = attachment({ mime: 'application/pdf', filename: 'same.pdf' });
      const inline: TranscriptImage = { kind: 'inline', src: 'data:image/png;base64,AA', alt: 'chart' };
      const view = await mount(
        <TranscriptAttachmentGallery daemon={daemon} images={[repeated, repeated, inline, inline]} />,
      );
      expect(view.container.querySelectorAll('img')).toHaveLength(2);
      expect(view.container.textContent?.match(/same\.pdf/g)).toHaveLength(2);
      await view.unmount();
    } finally {
      restore();
    }
  });
});

describe('Open on a small card shows the file beside the chat', () => {
  const clip = (overrides: Partial<StoredTranscriptAttachment> = {}) =>
    attachment({ attachmentId: 'att-9', filename: 'rain.webm', mime: 'video/webm', ...overrides });
  const listing = (size: number) => ({
    files: [
      {
        id: 'att-9',
        filename: 'rain.webm',
        mime: 'video/webm',
        size,
        createdAt: '2026-12-26T00:00:00.000Z',
        large: false,
        present: true,
      },
    ],
  });
  const press = async (client: ReturnType<typeof fakeClient>, card: StoredTranscriptAttachment) => {
    const restore = withBlindObserver();
    closeFileViewer();
    forgetFileLists(client as never);
    try {
      const view = await mount(
        <ConversationClientProvider client={client as unknown as PluginClient}>
          <TranscriptAttachmentGallery daemon={daemon} images={[card]} />
        </ConversationClientProvider>,
      );
      expect(view.container.textContent).toContain('Video');
      expect(view.container.textContent).not.toContain('video/webm');
      await interact(() => byLabel(view.container, 'Open rain.webm').click());
      await interact(() => Promise.resolve());
      return view;
    } finally {
      restore();
    }
  };

  it('waits for the chat’s list and shows the file with the size the list has, though the record had none', async () => {
    const client = fakeClient({ 'GET /v1/ferrets/:ferretId/attachments': () => listing(4_800) });
    const view = await press(client, clip({ size: undefined as never }));
    expect(fileViewerTarget()?.file.size).toBe(4_800);
    // The card itself learned the size from the list too (a person's own message has none in its record).
    expect(view.container.textContent).toContain('Video · 4.7 KB');
    await view.unmount();
    closeFileViewer();
  });

  it('when the list cannot be read, uses the card’s own size, and never an empty one', async () => {
    const down = () => {
      throw new Error('no answer');
    };
    const known = await press(fakeClient({ 'GET /v1/ferrets/:ferretId/attachments': down }), clip({ size: 6_000 }));
    expect(fileViewerTarget()?.file.size).toBe(6_000);
    await known.unmount();
    closeFileViewer();
    const unknown = await press(
      fakeClient({ 'GET /v1/ferrets/:ferretId/attachments': down }),
      clip({ size: undefined as never }),
    );
    expect(fileViewerTarget()).toBeUndefined();
    expect(unknown.container.textContent).toContain('This file could not be read.');
    expect(unknown.container.textContent).toContain('Try again');
    await unknown.unmount();
  });
});

describe('the document card', () => {
  it('waits for the bytes before offering Open and Download', async () => {
    const restore = withBlindObserver();
    try {
      const view = await mount(
        <TranscriptAttachmentGallery
          daemon={daemon}
          images={[attachment({ mime: 'application/pdf', filename: 'spec.pdf', size: 4_096 })]}
        />,
      );
      expect(view.container.textContent).toContain('loading file…');
      expect(view.container.textContent).toContain('PDF document · 4.0 KB');
      expect(byLabel(view.container, 'Open spec.pdf').tagName).toBe('BUTTON');
      expect(byLabel(view.container, 'Download spec.pdf').tagName).toBe('BUTTON');
      await view.unmount();
    } finally {
      restore();
    }
  });

  it('turns both controls into real links once the daemon answers', async () => {
    const restore = withVisibleObserver();
    const urls = countingUrls();
    try {
      const view = await mount(
        <AttachmentGalleryProvider urls={urls} load={async () => new Blob(['%PDF'], { type: 'application/pdf' })}>
          <TranscriptAttachmentGallery
            daemon={daemon}
            images={[
              attachment({
                mime: 'application/pdf',
                filename: 'spec.pdf',
                textExtraction: { method: 'pdfjs', characters: 120, truncated: true },
              }),
            ]}
          />
        </AttachmentGalleryProvider>,
      );
      const open = byLabel(view.container, 'Open spec.pdf');
      expect(open.tagName).toBe('A');
      expect(open.getAttribute('href')).toBe('blob:gallery/1');
      expect(byLabel(view.container, 'Download spec.pdf').getAttribute('download')).toBe('spec.pdf');
      expect(view.container.textContent).toContain('text extracted for agent · truncated');
      expect(view.container.textContent).not.toContain('loading file…');
      await view.unmount();
      // The provider owns the cache, so unmount revokes what it created.
      expect(urls.revoked).toEqual(['blob:gallery/1']);
    } finally {
      restore();
    }
  });

  it('reports a failed read, an extraction failure, and offers no Open for an unopenable type', async () => {
    const restore = withVisibleObserver();
    try {
      const view = await mount(
        <AttachmentGalleryProvider
          urls={countingUrls()}
          load={async () => {
            throw new Error('attachment expired');
          }}
        >
          <TranscriptAttachmentGallery
            daemon={daemon}
            images={[
              attachment({
                mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                filename: 'brief.docx',
                size: undefined,
                textExtractionFailure: {
                  code: 'password_protected_document',
                  message: 'the document is password protected',
                },
              }),
            ]}
          />
        </AttachmentGalleryProvider>,
      );
      expect(view.container.textContent).toContain('file could not be opened');
      expect(view.container.querySelector('[aria-label="Open brief.docx"]')).toBeNull();
      expect(view.container.querySelector('[aria-label="Download brief.docx"]')).toBeNull();
      await view.unmount();
    } finally {
      restore();
    }
  });

  it('states the extraction note without a truncation suffix when nothing was cut', async () => {
    const restore = withBlindObserver();
    try {
      const view = await mount(
        <TranscriptAttachmentGallery
          daemon={daemon}
          images={[
            attachment({
              mime: 'application/pdf',
              filename: 'spec.pdf',
              textExtraction: { method: 'pdfjs', characters: 12, truncated: false },
            }),
          ]}
        />,
      );
      expect(view.container.textContent).toContain('text extracted for agent');
      expect(view.container.textContent).not.toContain('· truncated');
      await view.unmount();
    } finally {
      restore();
    }
  });
});

describe('the image thumbnail', () => {
  it('shows an inline image immediately and opens it in the full-screen viewer', async () => {
    const view = await mount(
      <TranscriptAttachmentGallery
        daemon={daemon}
        images={[{ kind: 'inline', src: 'data:image/png;base64,AA', alt: 'a rendered chart' }]}
      />,
    );
    try {
      await interact(() => {
        byLabel(view.container, 'Expand a rendered chart').click();
      });
      const dialog = must(view.container.querySelector('dialog'), 'the viewer dialog');
      expect(dialog.getAttribute('aria-label')).toBe('Image viewer: a rendered chart');
      expect((dialog as HTMLDialogElement).open).toBe(true);
      // Tab is trapped inside the dialog rather than escaping to the page.
      pressKey(dialog, 'Tab');
      await interact(() => {
        byLabel(view.container, 'Close image viewer').click();
      });
      expect(view.container.querySelector('dialog')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('closes on Escape and on the dialog’s own cancel and close events', async () => {
    const view = await mount(
      <TranscriptAttachmentGallery
        daemon={daemon}
        images={[{ kind: 'inline', src: 'data:image/png;base64,AA', alt: 'chart' }]}
      />,
    );
    try {
      const expand = (): Promise<void> =>
        interact(() => {
          byLabel(view.container, 'Expand chart').click();
        });
      const dialog = (): HTMLDialogElement =>
        must(view.container.querySelector<HTMLDialogElement>('dialog'), 'the expanded dialog');

      await expand();
      await interact(() => {
        pressKey(document, 'Escape');
      });
      expect(view.container.querySelector('dialog')).toBeNull();

      await expand();
      await interact(() => {
        dialog().dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }));
      });
      expect(view.container.querySelector('dialog')).toBeNull();

      await expand();
      await interact(() => {
        const closing = dialog();
        closing.removeAttribute('open');
        closing.dispatchEvent(new Event('close', { bubbles: true }));
      });
      expect(view.container.querySelector('dialog')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('loads a stored image lazily and paints it once the bytes arrive', async () => {
    const restore = withVisibleObserver();
    const urls = countingUrls();
    const asked: string[] = [];
    try {
      const view = await mount(
        <AttachmentGalleryProvider
          urls={urls}
          load={async (connection, scope) => {
            asked.push(`${connection.daemonId}/${scope.ferretId}/${scope.attachmentId}`);
            return new Blob(['png'], { type: 'image/png' });
          }}
        >
          <TranscriptAttachmentGallery daemon={daemon} images={[attachment({ alt: 'a wiring diagram' })]} />
        </AttachmentGalleryProvider>,
      );
      expect(asked).toEqual(['gallery-daemon/gallery-session/att-1']);
      const image = must(view.container.querySelector('img'), 'the thumbnail image');
      expect(image.getAttribute('src')).toBe('blob:gallery/1');
      expect(image.getAttribute('alt')).toBe('a wiring diagram');
      await view.unmount();
    } finally {
      restore();
    }
  });

  it('shows the placeholder while the read is still in flight', async () => {
    const restore = withVisibleObserver();
    try {
      const view = await mount(
        <AttachmentGalleryProvider urls={countingUrls()} load={() => new Promise<Blob>(() => undefined)}>
          <TranscriptAttachmentGallery daemon={daemon} images={[attachment()]} />
        </AttachmentGalleryProvider>,
      );
      expect(byLabel(view.container, 'Loading diagram.png').getAttribute('role')).toBe('status');
      await view.unmount();
    } finally {
      restore();
    }
  });

  it('refuses bytes the daemon did not send as an image, and says so with the size', async () => {
    const restore = withVisibleObserver();
    try {
      const view = await mount(
        <AttachmentGalleryProvider urls={countingUrls()} load={async () => new Blob(['<html>'], { type: 'text/html' })}>
          <TranscriptAttachmentGallery daemon={daemon} images={[attachment()]} />
        </AttachmentGalleryProvider>,
      );
      expect(view.container.textContent).toContain('no longer available');
      expect(view.container.textContent).toContain('diagram.png');
      expect(view.container.textContent).toContain('2.0 KB');
      await view.unmount();
    } finally {
      restore();
    }
  });

  it('falls back to the broken-image card when the painted image itself errors', async () => {
    const view = await mount(
      <TranscriptAttachmentGallery
        daemon={daemon}
        images={[{ kind: 'inline', src: 'data:image/png;base64,AA', alt: 'chart' }]}
      />,
    );
    try {
      await interact(() => {
        must(view.container.querySelector('img'), 'the thumbnail image').dispatchEvent(new Event('error'));
      });
      expect(view.container.textContent).toContain('no longer available');
    } finally {
      await view.unmount();
    }
  });

  it('is read 320 px ahead, around the chat’s own box', async () => {
    const original = globalThis.IntersectionObserver;
    const around: unknown[] = [];
    globalThis.IntersectionObserver = class {
      constructor(_: unknown, { root, rootMargin }: IntersectionObserverInit) {
        if (rootMargin !== undefined) around.push([(root as Element | null)?.className, rootMargin]);
      }
      observe(): void {}
      disconnect(): void {}
    } as unknown as typeof IntersectionObserver;
    try {
      const view = await mount(
        <div className="fy-transcript">
          <AttachmentGalleryProvider urls={countingUrls()} load={async () => new Blob(['x'], { type: 'image/png' })}>
            <TranscriptAttachmentGallery daemon={daemon} images={[attachment()]} />
          </AttachmentGalleryProvider>
        </div>,
      );
      expect(around).toEqual([['fy-transcript', '320px']]);
      await view.unmount();
    } finally {
      globalThis.IntersectionObserver = original;
    }
  });

  it('loads eagerly in a DOM that has no IntersectionObserver at all', async () => {
    const original = globalThis.IntersectionObserver;
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    try {
      const view = await mount(
        <AttachmentGalleryProvider urls={countingUrls()} load={async () => new Blob(['x'], { type: 'image/png' })}>
          <TranscriptAttachmentGallery daemon={daemon} images={[attachment()]} />
        </AttachmentGalleryProvider>,
      );
      expect(view.container.querySelector('img')).not.toBeNull();
      await view.unmount();
    } finally {
      globalThis.IntersectionObserver = original;
    }
  });

  it('gives an attachment outside a provider its own cache, read through the half’s client, and revokes it on unmount', async () => {
    const restore = withVisibleObserver();
    const original = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    const created: string[] = [];
    const revoked: string[] = [];
    URL.createObjectURL = (() => {
      const url = `blob:standalone/${created.length + 1}`;
      created.push(url);
      return url;
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = ((url: string) => {
      revoked.push(url);
    }) as typeof URL.revokeObjectURL;
    const client = fakeClient(() => ({
      attachment: {
        id: 'att-1',
        filename: 'diagram.png',
        mime: 'image/png',
        size: 3,
        sha256: 'a'.repeat(64),
        createdAt: '2026-10-22T00:00:00.000Z',
      },
      base64: btoa('png'),
    }));
    try {
      const view = await mount(
        <ConversationClientProvider client={client as PluginClient}>
          <TranscriptAttachmentGallery daemon={daemon} images={[attachment()]} />
        </ConversationClientProvider>,
      );
      // The picture is read once by its own route; the chat's list of files (shared, one per chat) is the only other read.
      expect(client.callsTo('GET /v1/ferrets/:ferretId/attachments/:attachmentId').map(call => call.params)).toEqual([
        { ferretId: 'gallery-session', attachmentId: 'att-1' },
      ]);
      expect(client.calls.filter(call => call.route !== 'GET /v1/ferrets/:ferretId/attachments')).toHaveLength(1);
      expect(created).toEqual(['blob:standalone/1']);
      expect(must(view.container.querySelector('img'), 'the thumbnail').getAttribute('src')).toBe('blob:standalone/1');
      await view.unmount();
      expect(revoked).toEqual(['blob:standalone/1']);
    } finally {
      URL.createObjectURL = original;
      URL.revokeObjectURL = revoke;
      restore();
    }
  });

  it('reads a transcript picture outside a provider through the transcript route, by its handle', async () => {
    const restore = withVisibleObserver();
    const original = URL.createObjectURL;
    URL.createObjectURL = (() => 'blob:transcript/1') as typeof URL.createObjectURL;
    const client = fakeClient(() => ({
      image: { handle: '4096.2048.0', mediaType: 'image/png', byteLength: 3 },
      base64: btoa('png'),
    }));
    try {
      const view = await mount(
        <ConversationClientProvider client={client as PluginClient}>
          <TranscriptAttachmentGallery
            daemon={daemon}
            images={[
              {
                kind: 'transcript',
                ferretId: 'gallery-session',
                handle: '4096.2048.0',
                mediaType: 'image/png',
                alt: 'a screenshot',
              },
            ]}
          />
        </ConversationClientProvider>,
      );
      expect(client.calls.map(call => [call.route, call.params])).toEqual([
        ['GET /v1/ferrets/:ferretId/transcript-images/:handle', { ferretId: 'gallery-session', handle: '4096.2048.0' }],
      ]);
      // The download schema reads today's dotted handle, so the answer is accepted and the picture is painted.
      expect(must(view.container.querySelector('img'), 'the picture').getAttribute('src')).toBe('blob:transcript/1');
      await view.unmount();
    } finally {
      URL.createObjectURL = original;
      restore();
    }
  });
});

describe('a large file under a message', () => {
  const ID = `att_${'ab'.repeat(32)}`;
  const listed = (large: boolean, present = true) => ({
    files: [
      {
        id: ID,
        filename: 'clip.mov',
        mime: 'video/quicktime',
        size: 5_000_000_000,
        createdAt: '2026-12-26T00:00:00.000Z',
        large,
        present,
      },
    ],
  });
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) await interact(async () => await Promise.resolve());
  };

  it('shows its name, kind and size and Open once the list says it is large, in place of what was drawn', async () => {
    const restore = withVisibleObserver();
    const old: string[] = [];
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/attachments': () => listed(true),
      'GET /v1/ferrets/:ferretId/attachments/:attachmentId': () => {
        old.push('old route');
        throw new Error('404');
      },
    });
    try {
      const view = await mount(
        <ConversationClientProvider client={client as unknown as PluginClient}>
          <TranscriptAttachmentGallery
            daemon={daemon}
            images={[attachment({ attachmentId: ID, filename: 'clip.mov', mime: 'video/quicktime', size: 1 })]}
          />
        </ConversationClientProvider>,
      );
      await settle();
      expect(view.container.textContent).toContain('clip.mov');
      expect(view.container.textContent).toContain('4.7 GB');
      expect(view.container.querySelector('button[aria-label="Open clip.mov"]')).not.toBeNull();
      expect(view.container.textContent).not.toContain('could not be opened');
      expect(view.container.querySelector('[data-large-file]')).not.toBeNull();
      await view.unmount();
    } finally {
      restore();
    }
  });

  it('a small picture starts loading before the list has answered: it never waits for the list', async () => {
    const restore = withVisibleObserver();
    const asked: string[] = [];
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/attachments': () => new Promise(() => undefined),
      'GET /v1/ferrets/:ferretId/attachments/:attachmentId': () => {
        asked.push('picture');
        return {
          id: ID,
          filename: 'shot.png',
          mime: 'image/png',
          size: 3,
          base64: 'AAAA',
          sha256: 'b'.repeat(64),
          createdAt: '2026-12-26T00:00:00.000Z',
        };
      },
    });
    try {
      const view = await mount(
        <ConversationClientProvider client={client as unknown as PluginClient}>
          <TranscriptAttachmentGallery
            daemon={daemon}
            images={[attachment({ attachmentId: ID, filename: 'shot.png', mime: 'image/png' })]}
          />
        </ConversationClientProvider>,
      );
      await settle();
      expect(asked).toEqual(['picture']);
      expect(view.container.querySelector('[data-large-file]')).toBeNull();
      await view.unmount();
    } finally {
      restore();
    }
  });

  it('a large file that is not on this computer says so; a file that is not large is drawn as it always was', async () => {
    const restore = withVisibleObserver();
    try {
      const gone = fakeClient({ 'GET /v1/ferrets/:ferretId/attachments': () => listed(true, false) });
      const first = await mount(
        <ConversationClientProvider client={gone as unknown as PluginClient}>
          <TranscriptAttachmentGallery
            daemon={daemon}
            images={[attachment({ attachmentId: ID, filename: 'clip.mov', mime: 'video/quicktime' })]}
          />
        </ConversationClientProvider>,
      );
      await settle();
      expect(first.container.textContent).toContain('This file is not on this computer');
      await first.unmount();
      const small = fakeClient({
        'GET /v1/ferrets/:ferretId/attachments': () => listed(false),
        'GET /v1/ferrets/:ferretId/attachments/:attachmentId': () => ({
          id: ID,
          filename: 'clip.mov',
          mime: 'video/quicktime',
          size: 3,
          base64: 'AAAA',
          sha256: 'b'.repeat(64),
          createdAt: '2026-12-26T00:00:00.000Z',
        }),
      });
      const second = await mount(
        <ConversationClientProvider client={small as unknown as PluginClient}>
          <TranscriptAttachmentGallery
            daemon={daemon}
            images={[attachment({ attachmentId: ID, filename: 'clip.mov', mime: 'video/quicktime' })]}
          />
        </ConversationClientProvider>,
      );
      await settle();
      expect(small.calls.some(call => call.route === 'GET /v1/ferrets/:ferretId/attachments/:attachmentId')).toBe(true);
      expect(second.container.querySelector('[data-large-file]')).toBeNull();
      await second.unmount();
    } finally {
      restore();
    }
  });
});
