import { afterEach, describe, expect, it } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import { publishLinkMode, type LinkMode } from '@ferretry/plugin-connections/contract';
import type { TranscriptImageMarker } from '../../../../contract/index.ts';
import { type HandoffSource, HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { AttachmentGalleryProvider } from '../../../../app/composer/attachment-gallery.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { forgetTapped, sizeHint, TapToLoad } from '../../../../app/features/tap-to-load/tap-to-load.tsx';

const marker = (ordinal: number): TranscriptImageMarker => ({
  handle: { recordOffset: 4096, recordLength: 2048, ordinal, identity: '0123456789abcdef' },
  mediaType: 'image/png',
});
const source: HandoffSource = {
  daemon: daemonConnection('chat-daemon'),
  sessionId: 'chat-session',
  read: () => Promise.reject(new Error('no hand-offs here')),
};
const row: TranscriptEntry = { id: 'img', kind: 'user', text: '', images: [marker(0), marker(1)] };

/** The link mode a suite sets by hand, through the same publication Connections' app half uses. */
const linkMode = (initial: LinkMode) => {
  let mode = initial;
  const listeners = new Set<() => void>();
  const withdraw = publishLinkMode({
    linkMode: () => mode,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  return {
    set: (next: LinkMode) => {
      mode = next;
      for (const listener of [...listeners]) listener();
    },
    withdraw,
  };
};

let restore: () => void = () => undefined;
afterEach(() => {
  restore();
  forgetTapped();
});
const observeVisible = (): void => {
  const original = globalThis.IntersectionObserver;
  class Observer {
    readonly #notify: (entries: readonly { isIntersecting: boolean }[]) => void;
    constructor(notify: (entries: readonly { isIntersecting: boolean }[]) => void) {
      this.#notify = notify;
    }
    observe(): void {
      this.#notify([{ isIntersecting: true }]);
    }
    disconnect(): void {}
  }
  globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
  restore = () => {
    globalThis.IntersectionObserver = original;
  };
};

const chat = (asked: string[]) => (
  <AttachmentGalleryProvider
    urls={{ create: () => 'blob:x', revoke: () => undefined }}
    load={
      (async (_daemon: unknown, scope: { attachmentId: string }) => {
        asked.push(scope.attachmentId);
        return new Blob(['x'], { type: 'image/png' });
      }) as never
    }
  >
    <HandoffSourceProvider source={source}>
      <TranscriptRow answered entry={row} />
    </HandoffSourceProvider>
  </AttachmentGalleryProvider>
);

describe('heavy content on tap', () => {
  it('says the size when it is known, and just "Tap to load" when it is not', () => {
    expect(sizeHint(340_000)).toBe(' (≈ 340 KB)');
    expect(sizeHint(2_100_000)).toBe(' (≈ 2.1 MB)');
    expect(sizeHint(undefined)).toBe('');
    expect(sizeHint(0)).toBe('');
  });

  it('in the mode an image is a placeholder that asks for nothing, and loads on tap', async () => {
    observeVisible();
    const mode = linkMode('saver');
    const asked: string[] = [];
    const view = await mount(chat(asked));
    try {
      const button = must(view.container.querySelector('[data-tap-to-load="image"]'), 'the image placeholder');
      expect(button.textContent).toBe('Tap to load (≈ 4 KB)');
      expect(view.container.querySelector('img')).toBeNull();
      expect(view.container.querySelectorAll('[data-transcript-image-state]')).toHaveLength(0);
      expect(asked).toEqual([]);
      await interact(() => (button as HTMLElement).click());
      // The pictures are mounted now (each is its own loader, which asks once it is near the viewport).
      expect(view.container.querySelector('[data-tap-to-load]')).toBeNull();
      expect(view.container.querySelectorAll('[data-transcript-image-state]')).toHaveLength(2);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('in the normal mode it is a no-op: no placeholder, the image loads by itself', async () => {
    observeVisible();
    const mode = linkMode('normal');
    const asked: string[] = [];
    const view = await mount(chat(asked));
    try {
      expect(view.container.querySelector('[data-tap-to-load]')).toBeNull();
      expect(asked.length).toBe(2);
      expect(view.container.querySelectorAll('img')).toHaveLength(2);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('follows the mode while on screen: a placeholder appears when the link turns slow', async () => {
    const mode = linkMode('normal');
    const view = await mount(
      <TapToLoad bytes={5_000} what="thing">
        <p data-body="">the thing</p>
      </TapToLoad>,
    );
    try {
      expect(view.container.querySelector('[data-body]')).not.toBeNull();
      await interact(() => mode.set('saver'));
      expect(view.container.querySelector('[data-body]')).toBeNull();
      expect(view.container.querySelector('[data-tap-to-load="thing"]')?.textContent).toBe('Tap to load (≈ 5 KB)');
      await interact(() => (view.container.querySelector('[data-tap-to-load]') as HTMLElement).click());
      expect(view.container.querySelector('[data-body]')).not.toBeNull();
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('a tap is not forgotten when the row is drawn anew (live row to settled row): the same content under another key stays loaded', async () => {
    const mode = linkMode('saver');
    const row = (key: string) => (
      <TapToLoad key={key} memory="body-of-one-message" what="illustration">
        <p data-body="">the look</p>
      </TapToLoad>
    );
    const view = await mount(row('live'));
    try {
      expect(view.container.querySelector('[data-body]')).toBeNull();
      await interact(() => (view.container.querySelector('[data-tap-to-load]') as HTMLElement).click());
      expect(view.container.querySelector('[data-body]')).not.toBeNull();
      await view.render(row('settled'));
      expect(view.container.querySelector('[data-body]')).not.toBeNull();
      expect(view.container.querySelector('[data-tap-to-load]')).toBeNull();
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('a preview that stands stays when the link turns slow; another content still waits for its tap', async () => {
    const mode = linkMode('normal');
    const view = await mount(
      <>
        <TapToLoad memory="drawn" what="illustration">
          <p data-body="drawn">drawn</p>
        </TapToLoad>
        <TapToLoad memory="newcomer" what="illustration">
          <p data-body="newcomer">newcomer</p>
        </TapToLoad>
      </>,
    );
    try {
      expect(view.container.querySelectorAll('[data-body]')).toHaveLength(2);
      await interact(() => mode.set('saver'));
      expect(view.container.querySelectorAll('[data-body]')).toHaveLength(2);
      await view.render(
        <>
          <TapToLoad key="again" memory="drawn" what="illustration">
            <p data-body="drawn">drawn</p>
          </TapToLoad>
          <TapToLoad key="never-drawn" memory="never" what="illustration">
            <p data-body="never">never</p>
          </TapToLoad>
        </>,
      );
      expect(view.container.querySelector('[data-body="drawn"]')).not.toBeNull();
      expect(view.container.querySelector('[data-body="never"]')).toBeNull();
      expect(view.container.querySelectorAll('[data-tap-to-load]')).toHaveLength(1);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });
});
