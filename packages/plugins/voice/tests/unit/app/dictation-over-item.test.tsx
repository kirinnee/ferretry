/**
 * AN AGENDA ITEM OVER A CHAT (the owner's side, 2026-12-26): the chat's box lies under the item, out of sight and out of reach. A dictation
 * that was begun there goes on: it is SEEN and can be STOPPED over the item, its words land in the chat, and no second microphone opens.
 */
import { PageStripPlace } from '@ferretry/app';
import { PageCoveredProvider } from '@ferretry/app/testing/router';
import { describe, expect, it } from 'bun:test';
import { DictationControl } from '../../../app/components/dictation-control.tsx';
import type { ShortcutHost } from '../../../app/hooks/use-dictation-shortcut.ts';
import { DEFAULT_STT_SETTINGS } from '../../../app/lib/stt/stt-settings.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { type FakeRecognitionProvider, fakeRecognitionProvider } from '../../support/app/browser-recognition.ts';
import { interact, mount, must } from '../../support/app/dom.ts';

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const settings = { ...DEFAULT_STT_SETTINGS, engine: 'browser' } as const;

const world = () => {
  const drafts = { chat: 'Half a sentence', item: '' };
  const chat: FakeRecognitionProvider = fakeRecognitionProvider({ endsOnStop: true });
  const item: FakeRecognitionProvider = fakeRecognitionProvider({ endsOnStop: true });
  const heard = new Map<string, (event: Event) => void>();
  /** The shortcut as the item's box hears it. */
  const keys: ShortcutHost = {
    keys: {
      addEventListener: (type, listener) => {
        heard.set(type, listener);
      },
      removeEventListener: () => undefined,
    },
    visibility: { addEventListener: () => undefined, removeEventListener: () => undefined },
    visibilityState: () => 'visible',
    now: () => 0,
  };
  // On the page, as the item's message box is: the shortcut listens to nothing else.
  const box = document.createElement('textarea');
  document.body.appendChild(box);
  const page = (open: boolean, place = true) => (
    <>
      <PageCoveredProvider value={open}>
        <div data-chat="" inert={open}>
          <DictationControl
            daemon={daemon}
            draft={drafts.chat}
            onDraftChange={next => {
              drafts.chat = next.text;
            }}
            recognition={chat}
            settings={settings}
            shortcutHost={null}
            waveformRuntime={() => null}
          />
        </div>
      </PageCoveredProvider>
      {open ? (
        <div data-item="">
          {place ? <PageStripPlace /> : null}
          <DictationControl
            composerRef={{ current: box }}
            daemon={daemon}
            draft={drafts.item}
            onDraftChange={next => {
              drafts.item = next.text;
            }}
            recognition={item}
            settings={settings}
            shortcutHost={keys}
            waveformRuntime={() => null}
          />
        </div>
      ) : null}
    </>
  );
  return {
    drafts,
    chat,
    item,
    page,
    leave: () => box.remove(),
    shortcut: () => {
      // One tap: down and up at once.
      for (const type of ['keydown', 'keyup']) {
        const event = new KeyboardEvent(type, { key: 'Alt', code: 'AltLeft', altKey: type === 'keydown' });
        Object.defineProperty(event, 'target', { value: box });
        heard.get(type)?.(event);
      }
    },
  };
};
const mic = (root: ParentNode, where: string): HTMLButtonElement =>
  must(root.querySelector<HTMLButtonElement>(`${where} > button[aria-pressed]`), `the microphone of ${where}`);
const strip = (root: ParentNode): HTMLElement | null =>
  root.querySelector('[data-item] [data-page-strip] [data-dictation-panel]');

describe('a dictation of the chat while an item is open over it', () => {
  const begun = async () => {
    const made = world();
    const view = await mount(made.page(false));
    await interact(() => mic(view.container, '[data-chat]').click());
    await interact(() => made.chat.begin());
    return { ...made, view };
  };

  it('is seen over the item, says whom it is for, and Stop ends it; its words land in the chat', async () => {
    const { chat, drafts, page, view } = await begun();
    await view.render(page(true));
    expect(strip(view.container)?.textContent).toContain('For the chat');
    expect(view.container.querySelector('[data-chat] [data-dictation-panel]')).toBeNull();
    await interact(() => chat.speak('and the rest'));
    await interact(() =>
      must(strip(view.container)?.querySelector<HTMLButtonElement>('button[aria-label^="Stop"]'), 'Stop').click(),
    );
    expect(mic(view.container, '[data-chat]').getAttribute('aria-pressed')).toBe('false');
    const insert = [...(strip(view.container)?.querySelectorAll('button') ?? [])].find(each =>
      each.textContent?.includes('Insert'),
    );
    await interact(() => must(insert, 'Insert').click());
    expect(drafts).toEqual({ chat: 'Half a sentence and the rest', item: '' });
    await view.unmount();
  });

  it('is seen even when its panel was hidden in the chat, and cannot be hidden over the item', async () => {
    const { page, view } = await begun();
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('button[aria-label^="Hide dictation"]'), 'Hide').click(),
    );
    await view.render(page(true));
    expect(strip(view.container)).not.toBeNull();
    expect(view.container.querySelector('button[aria-label^="Hide dictation"]')).toBeNull();
    await view.unmount();
  });

  it('is stopped by the microphone of the item and by the shortcut, and neither begins a second one', async () => {
    for (const by of ['mic', 'shortcut'] as const) {
      const { item, leave, page, shortcut, view } = await begun();
      await view.render(page(true));
      await interact(() => (by === 'mic' ? mic(view.container, '[data-item]').click() : shortcut()));
      expect(mic(view.container, '[data-chat]').getAttribute('aria-pressed'), by).toBe('false');
      expect(mic(view.container, '[data-item]').getAttribute('aria-pressed'), by).toBe('false');
      expect(item.created, by).toBe(0);
      leave();
      await view.unmount();
    }
  });

  it('after a tap of the shortcut stopped it, the very next tap begins the item’s own', async () => {
    const { item, leave, page, shortcut, view } = await begun();
    await view.render(page(true));
    await interact(shortcut);
    expect(item.created).toBe(0);
    await interact(shortcut);
    expect(item.created).toBe(1);
    leave();
    await view.unmount();
  });

  it('is one take: the same after the item is closed again', async () => {
    const { chat, page, view } = await begun();
    await view.render(page(true));
    await view.render(page(false));
    expect(mic(view.container, '[data-chat]').getAttribute('aria-pressed')).toBe('true');
    expect(view.container.querySelector('[data-chat] [data-dictation-panel]')).not.toBeNull();
    expect(chat.created).toBe(1);
    await view.unmount();
  });

  it('with no take running the item’s own microphone begins one', async () => {
    const { item, page } = world();
    const view = await mount(page(true));
    await interact(() => mic(view.container, '[data-item]').click());
    expect(item.created).toBe(1);
    await view.unmount();
  });
});
