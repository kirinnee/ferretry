import { afterEach, describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, must } from '@ferretry/app/testing';
import { publishLinkMode, type LinkMode } from '@ferretry/plugin-connections/contract';
import type { TranscriptImageMarker } from '../../../../contract/index.ts';
import { type HandoffSource, HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { AttachmentGalleryProvider } from '../../../../app/composer/attachment-gallery.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { useKeepDrawn } from '../../../../app/features/tap-to-load/keep-drawn.ts';
import {
  forgetRemembered,
  heavyOnTap,
  sizeHint,
  TapToLoad,
} from '../../../../app/features/tap-to-load/tap-to-load.tsx';
import { FY_RENDER_COMPONENT_BLOCK } from '../../../../app/hypermedia/fy-render-host.tsx';
import { fyRenderFences } from '../../../../app/render/fences.tsx';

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
  forgetRemembered();
});
/** Every element is near the screen, or none is; a number says how many are, the first ones. */
const observeAs = (near: boolean | number): void => {
  restore();
  let seen = 0;
  const original = globalThis.IntersectionObserver;
  class Observer {
    readonly #notify: (entries: readonly { isIntersecting: boolean }[]) => void;
    constructor(notify: (entries: readonly { isIntersecting: boolean }[]) => void) {
      this.#notify = notify;
    }
    observe(): void {
      seen += 1;
      this.#notify([{ isIntersecting: typeof near === 'number' ? seen <= near : near }]);
    }
    disconnect(): void {}
  }
  globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
  restore = () => {
    globalThis.IntersectionObserver = original;
  };
};

type Load = (asks: number) => Promise<Blob>;
const picture: Load = () => Promise.resolve(new Blob(['x'], { type: 'image/png' }));
const chat = (asked: string[], load: Load = picture) => (
  <AttachmentGalleryProvider
    urls={{ create: () => 'blob:x', revoke: () => undefined }}
    load={
      ((_daemon: unknown, scope: { attachmentId: string }) => {
        asked.push(scope.attachmentId);
        return load(asked.length);
      }) as never
    }
  >
    <HandoffSourceProvider source={source}>
      <TranscriptRow answered entry={row} />
    </HandoffSourceProvider>
  </AttachmentGalleryProvider>
);

const SVG = `type: svg
alt: a red box
---
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/></svg>`;

describe('heavy content on tap', () => {
  it('says the size when it is known, and just "Tap to load" when it is not', () => {
    expect(sizeHint(340_000)).toBe(' (≈ 340 KB)');
    expect(sizeHint(2_100_000)).toBe(' (≈ 2.1 MB)');
    expect(sizeHint(undefined)).toBe('');
    expect(sizeHint(0)).toBe('');
  });

  it('in the mode an image is a placeholder that asks for nothing, and loads on tap', async () => {
    observeAs(true);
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
    observeAs(true);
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

  it('when the link turns slow, what is not drawn yet becomes a placeholder', async () => {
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

  it('when the link turns slow, a drawn picture and the viewer open over it stay', async () => {
    observeAs(true);
    const mode = linkMode('normal');
    const asked: string[] = [];
    const view = await mount(chat(asked));
    try {
      const drawn = [...view.container.querySelectorAll('img')];
      expect(drawn).toHaveLength(2);
      await interact(() => must(drawn[0]?.closest('button'), 'the picture').click());
      const viewer = must(document.querySelector('dialog'), 'the viewer');
      await interact(() => mode.set('saver'));
      expect(view.container.querySelector('[data-tap-to-load]')).toBeNull();
      // The same elements: nothing was taken away and put back, and nothing was asked for again.
      expect(drawn.every(image => image.isConnected)).toBe(true);
      expect(document.querySelector('dialog')).toBe(viewer);
      expect(asked).toHaveLength(2);
      await interact(() => mode.set('normal'));
      expect(drawn.every(image => image.isConnected)).toBe(true);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('when the link turns slow, a picture still on its way stays and arrives', async () => {
    observeAs(true);
    const mode = linkMode('normal');
    const asked: string[] = [];
    const arrive: ((blob: Blob) => void)[] = [];
    const view = await mount(chat(asked, () => new Promise(resolve => arrive.push(resolve))));
    try {
      await interact(() => mode.set('saver'));
      expect(view.container.querySelectorAll('[data-transcript-image-state="loading"]')).toHaveLength(2);
      await interact(() => {
        for (const give of arrive) give(new Blob(['x'], { type: 'image/png' }));
      });
      expect(view.container.querySelectorAll('img')).toHaveLength(2);
      expect(asked).toHaveLength(2);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('when the link turns slow, pictures far from the screen become a placeholder and ask for nothing', async () => {
    observeAs(false);
    const mode = linkMode('normal');
    const asked: string[] = [];
    const view = await mount(chat(asked));
    try {
      expect(view.container.querySelectorAll('[data-transcript-image-state="loading"]')).toHaveLength(2);
      await interact(() => mode.set('saver'));
      expect(view.container.querySelector('[data-tap-to-load="image"]')).not.toBeNull();
      expect(asked).toEqual([]);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('pictures that failed become a placeholder on a slow link, and its tap asks again', async () => {
    observeAs(true);
    const mode = linkMode('normal');
    const asked: string[] = [];
    const view = await mount(chat(asked, asks => (asks <= 2 ? Promise.reject(new Error('cut')) : picture(asks))));
    try {
      expect(view.container.querySelectorAll('[data-transcript-image-state="failed"]')).toHaveLength(2);
      await interact(() => mode.set('saver'));
      const button = must(view.container.querySelector('[data-tap-to-load="image"]'), 'the image placeholder');
      await interact(() => (button as HTMLElement).click());
      expect(view.container.querySelectorAll('img')).toHaveLength(2);
      expect(asked).toHaveLength(4);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('when the link turns slow, one drawn picture stays and the far one of the same message waits for a tap', async () => {
    observeAs(1);
    const mode = linkMode('normal');
    const asked: string[] = [];
    const view = await mount(chat(asked));
    try {
      const drawn = must(view.container.querySelector('img'), 'the near picture');
      await interact(() => mode.set('saver'));
      expect(drawn.isConnected).toBe(true);
      const buttons = view.container.querySelectorAll('[data-tap-to-load="image"]');
      expect(buttons).toHaveLength(1);
      expect(asked).toHaveLength(1);
      observeAs(true);
      await interact(() => (buttons[0] as HTMLElement).click());
      expect(view.container.querySelector('[data-tap-to-load]')).toBeNull();
      expect(view.container.querySelectorAll('img')).toHaveLength(2);
      expect(drawn.isConnected).toBe(true);
      expect(asked).toHaveLength(2);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('when the link turns slow, one failed picture is asked again by its own tap and the drawn one stays', async () => {
    observeAs(true);
    const mode = linkMode('normal');
    const asked: string[] = [];
    const view = await mount(chat(asked, asks => (asks === 2 ? Promise.reject(new Error('cut')) : picture(asks))));
    try {
      const drawn = must(view.container.querySelector('img'), 'the picture that came');
      expect(view.container.querySelectorAll('[data-transcript-image-state="failed"]')).toHaveLength(1);
      await interact(() => mode.set('saver'));
      const buttons = view.container.querySelectorAll('[data-tap-to-load="image"]');
      expect(buttons).toHaveLength(1);
      await interact(() => (buttons[0] as HTMLElement).click());
      expect(view.container.querySelectorAll('img')).toHaveLength(2);
      expect(drawn.isConnected).toBe(true);
      expect(asked).toHaveLength(3);
      expect(asked[2]).toBe(asked[1] as string);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('a picture that fails after its tap says why and does not turn into a button again', async () => {
    observeAs(true);
    const mode = linkMode('saver');
    const view = await mount(chat([], () => Promise.reject(new Error('cut'))));
    try {
      await interact(() => (view.container.querySelector('[data-tap-to-load]') as HTMLElement).click());
      expect(view.container.querySelectorAll('[data-transcript-image-state="failed"]')).toHaveLength(2);
      expect(view.container.querySelector('[data-tap-to-load]')).toBeNull();
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('a fy-render file that could not be read becomes a placeholder on a slow link, and its tap reads it again', async () => {
    observeAs(true);
    const mode = linkMode('normal');
    let reads = 0;
    const fences = fyRenderFences({
      readWorkspaceMedia: () => {
        reads += 1;
        return Promise.resolve({ ok: false, reason: 'unavailable' });
      },
    });
    const Block = must(FY_RENDER_COMPONENT_BLOCK.Component, 'the fy-render block');
    const body = 'type: image\nalt: a shot\nsrc: @shot.png\n---\n';
    const view = await mount(
      <ReferenceSurfaceProvider surface={{ fences }}>
        <Block
          block={{ type: 'host', name: 'fy-render', llm: null } as never}
          data={{ ok: true, body, reason: null, alt: null, generated: null }}
        />
      </ReferenceSurfaceProvider>,
    );
    try {
      expect(view.container.querySelector('[data-fy-render-fallback="unavailable"]')).not.toBeNull();
      expect(reads).toBe(1);
      await interact(() => mode.set('saver'));
      const button = must(view.container.querySelector('[data-tap-to-load="illustration"]'), 'the placeholder');
      await interact(() => (button as HTMLElement).click());
      expect(reads).toBe(2);
      expect(view.container.querySelector('[data-fy-render-fallback="unavailable"]')).not.toBeNull();
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('when the link turns slow, a drawn terminal output and drawn fy-render blocks stay', async () => {
    observeAs(true);
    const mode = linkMode('normal');
    const Terminal = heavyOnTap('terminal output', () => <pre data-output="">42 pass</pre>);
    const Block = must(FY_RENDER_COMPONENT_BLOCK.Component, 'the fy-render block');
    const block = { type: 'host', name: 'fy-render', llm: null } as never;
    const fence = (ok: boolean, body: string) => ({ ok, body, reason: null, alt: null, generated: null });
    const view = await mount(
      <ReferenceSurfaceProvider surface={{ fences: fyRenderFences() }}>
        <Terminal />
        <Block block={block} data={fence(true, SVG)} />
        <Block block={block} data={fence(false, 'not a block')} />
      </ReferenceSurfaceProvider>,
    );
    try {
      const drawn = ['[data-output]', '[data-fy-render-presentation]', 'code'].map(part =>
        must(view.container.querySelector(part), part),
      );
      await interact(() => mode.set('saver'));
      expect(view.container.querySelector('[data-tap-to-load]')).toBeNull();
      expect(drawn.every(part => part.isConnected)).toBe(true);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  // What a row drawn ANEW (live row to settled row: another React key) must not forget: the tap, and what was drawn.
  const Part = ({ drawn = true, id }: { readonly drawn?: boolean; readonly id: string }) => {
    useKeepDrawn(drawn);
    return <p data-body={id}>{id}</p>;
  };

  it('a tap is not forgotten when the row is drawn anew: the same content under another key stays loaded', async () => {
    const mode = linkMode('saver');
    const row = (key: string) => (
      <TapToLoad key={key} memory="message-one" what="illustration">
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

  it('what was drawn stays after a new mount when the link turns slow, and a picture that failed is not remembered as drawn', async () => {
    const mode = linkMode('normal');
    const both = (key: string) => (
      <>
        <TapToLoad key={`ok-${key}`} memory="drawn-one" what="image">
          <Part id="ok" />
        </TapToLoad>
        <TapToLoad key={`bad-${key}`} memory="failed-one" what="image">
          <Part drawn={false} id="bad" />
        </TapToLoad>
      </>
    );
    const view = await mount(both('first'));
    try {
      expect(view.container.querySelectorAll('[data-body]')).toHaveLength(2);
      await interact(() => mode.set('saver'));
      await view.render(both('second'));
      expect(view.container.querySelector('[data-body="ok"]')).not.toBeNull();
      expect(view.container.querySelector('[data-body="bad"]')).toBeNull();
      expect(view.container.querySelectorAll('[data-tap-to-load]')).toHaveLength(1);
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('what is mounted from memory again and again and says nothing is forgotten, with no clock', async () => {
    const mode = linkMode('normal');
    const row = (key: string, drawn: boolean) => (
      <TapToLoad key={key} memory="drawn-before" what="image">
        <Part drawn={drawn} id="x" />
      </TapToLoad>
    );
    const view = await mount(row('first', true));
    try {
      expect(view.container.querySelector('[data-body]')).not.toBeNull();
      await interact(() => mode.set('saver'));
      // A new mount, silent: it stands as it did (no jump in size) for as long as it is there.
      await view.render(row('second', false));
      expect(view.container.querySelector('[data-body]')).not.toBeNull();
      // The next one is drawn before the silent one goes, so it stands too; the silent one is forgotten as it goes.
      await view.render(row('third', false));
      expect(view.container.querySelector('[data-body]')).not.toBeNull();
      // Mounted again and says nothing again: now it asks.
      await view.render(row('fourth', false));
      expect(view.container.querySelector('[data-body]')).toBeNull();
      expect(view.container.querySelector('[data-tap-to-load]')).not.toBeNull();
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('a tap on the message is remembered for the pictures inside it too, each with its own key', async () => {
    const mode = linkMode('saver');
    const message = (key: string) => (
      <TapToLoad key={key} memory="message-two" what="image">
        <TapToLoad memory="picture-a" what="image">
          <Part drawn={false} id="a" />
        </TapToLoad>
        <TapToLoad memory="picture-b" what="image">
          <Part drawn={false} id="b" />
        </TapToLoad>
      </TapToLoad>
    );
    const view = await mount(message('live'));
    try {
      await interact(() => (view.container.querySelector('[data-tap-to-load]') as HTMLElement).click());
      expect(view.container.querySelectorAll('[data-body]')).toHaveLength(2);
      await view.render(message('settled'));
      expect(view.container.querySelectorAll('[data-body]')).toHaveLength(2);
      expect(view.container.querySelector('[data-tap-to-load]')).toBeNull();
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });

  it('a look says what waits behind the button, with its own words', async () => {
    const mode = linkMode('saver');
    const view = await mount(
      <TapToLoad says="A look for the app. Tap to load its preview." what="illustration">
        <p data-body="">x</p>
      </TapToLoad>,
    );
    try {
      const button = must(view.container.querySelector('[data-tap-to-load="illustration"]'), 'the button');
      expect(button.textContent).toBe('A look for the app. Tap to load its preview.');
      expect(button.getAttribute('aria-label')).toBe('A look for the app. Tap to load its preview.');
    } finally {
      await view.unmount();
      mode.withdraw();
    }
  });
});
