/** The box of an agenda item says where its words go, and that something unsent waits in the chat under it (Kirin, 2026-12-26). */
import { afterEach, describe, expect, test } from 'bun:test';
import { writeMdComposePref } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { CloseOverlayProvider, OverlayOwnChatProvider } from '@ferretry/app/testing/router';
import type { ReactElement } from 'react';
import { Composer } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { withClient } from '../../../support/app/composer-host.tsx';

ensureDom();

class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const daemon = daemonConnection('d1');
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  writeMdComposePref('on');
});

/** The chat of Zoe with `chat` in its box, and an item of hers over `over` with `item` in its own box. */
const scene = async (given: { chat?: string; item?: string; over?: string | null; answering?: boolean }) => {
  const draftStore = new DaemonDraftStore(new MemoryStorage());
  if (given.chat !== undefined) draftStore.save(daemonFerretScope(daemon, 'zoe'), given.chat);
  if (given.item !== undefined) draftStore.save(daemonFerretScope(daemon, 'zoe', 'A5'), given.item);
  let closed = 0;
  const box = { api: { send: async () => ({}) as never }, daemon, draftStore, ferretId: 'zoe' };
  const page: ReactElement = withClient(
    <>
      <div data-chat="">
        <Composer {...box} uploadAttachment={() => new Promise(() => undefined)} />
      </div>
      <CloseOverlayProvider value={() => (closed += 1)}>
        <OverlayOwnChatProvider value={given.over === undefined ? 'd1/zoe' : given.over}>
          <div data-item="">
            <Composer
              {...box}
              draftSlot="A5"
              placeholder="Answer this item"
              {...(given.answering === false ? {} : { answering: 'Pick the month for the first group prices' })}
            />
          </div>
        </OverlayOwnChatProvider>
      </CloseOverlayProvider>
    </>,
  );
  mounted = await mount(page);
  const q = (selector: string) => mounted?.container.querySelector<HTMLElement>(selector) ?? null;
  return { q, closed: () => closed, waits: () => q('[data-item] [data-chat-waits]') };
};

describe('the sign of an item’s box', () => {
  for (const style of ['on', 'off'] as const)
    test(`the tray while empty, the tray and "Item" with words, and the item’s whole title for a screen reader (Markdown ${style})`, async () => {
      writeMdComposePref(style);
      const empty = await scene({});
      expect(empty.q('[data-item] [data-item-sign] svg')).not.toBeNull();
      expect(empty.q('[data-item] [data-item-sign]')?.textContent).toBe('');
      expect(empty.q('[data-item] [data-sign]')?.dataset['sign']).toBe('empty');
      const name = 'Answer to Pick the month for the first group prices';
      expect(empty.q('[data-item] label')?.textContent).toBe(name);
      if (style === 'on') expect(empty.q('[data-item] [role="textbox"]')?.getAttribute('aria-label')).toBe(name);
      expect(empty.q('[data-chat] [data-item-sign]'), 'never in the chat').toBeNull();
      expect(empty.q('[data-chat] label')?.textContent).toBe('Message');
      await mounted?.unmount();
      const words = await scene({ item: 'January' });
      expect(words.q('[data-item] [data-item-sign]')?.textContent).toBe('Item');
      expect(words.q('[data-item] [data-sign]')?.dataset['sign']).toBe('words');
    });

  test('hidden while the field is scrolled away from its first line, and back when the field is emptied', async () => {
    const s = await scene({ item: 'A long answer' });
    const layer = must(s.q('[data-item] [data-sign]'), 'the layer');
    const field = must(s.q('[data-item] [role="textbox"]'), 'the field');
    Object.defineProperty(field, 'scrollTop', { configurable: true, writable: true, value: 40 });
    await interact(() => field.dispatchEvent(new Event('scroll')));
    expect(layer.hasAttribute('data-scrolled')).toBe(true);
    await interact(() => {
      field.textContent = '';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(s.q('[data-item] [data-item-sign]')?.textContent).toBe('');
    expect(layer.hasAttribute('data-scrolled')).toBe(false);
  });

  test('no sign when the item was taken off the box: then the words are plain chat', async () => {
    const plain = await scene({ answering: false });
    expect(plain.q('[data-item-sign]')).toBeNull();
    expect(plain.q('[data-item] label')?.textContent).toBe('Message');
  });
});

describe('something unsent waits in the chat under the item', () => {
  test('words: "Draft" stands in the item’s row and a press closes the item', async () => {
    const s = await scene({ chat: 'Half a sentence' });
    const sign = must(s.waits(), 'Draft');
    expect(sign.textContent).toBe('Draft');
    expect(sign.getAttribute('aria-label')).toBe('Unsent words wait in the chat');
    expect(s.q('[data-chat] [data-chat-waits]')).toBeNull();
    await interact(() => sign.click());
    expect(s.closed()).toBe(1);
  });

  test('nothing there: no sign, and words of the item itself do not count', async () => {
    const s = await scene({ item: 'January' });
    expect(s.waits()).toBeNull();
  });

  test('a file that is still going up counts, from the moment it is put there', async () => {
    const s = await scene({});
    expect(s.waits()).toBeNull();
    const input = must(s.q('[data-chat] input[type="file"]'), 'the file input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'lake.txt')] });
    await interact(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(s.waits()).not.toBeNull();
  });

  test('only over that ferret’s own chat: elsewhere closing the item would not lead there', async () => {
    for (const over of [null, 'd1/tal']) {
      const s = await scene({ chat: 'Half a sentence', over });
      expect(s.waits()).toBeNull();
      await mounted?.unmount();
      mounted = null;
    }
  });
});
