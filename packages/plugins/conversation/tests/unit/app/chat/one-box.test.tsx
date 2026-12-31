/**
 * ONE MESSAGE BOX for a ferret's page (Kirin, 2026-12-28: "the ferret and the agenda should SHARE composer"): the box of an item that stands over its own
 * ferret's chat is drawn at the foot of that chat; one of the two is on the screen, and nothing typed for one can go to the other.
 * ONE ARROW, no switch: closing the item is the way back, and the words begun under it go on in the chat's box.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { useLayoutEffect } from 'react';
import { composerQuoteTarget, daemonFerretScope, getForegroundPinScope, writeMdComposePref } from '@ferretry/app';
import { ensureDom, interact, mount, type Mounted, must } from '@ferretry/app/testing';
import { CloseOverlayProvider, OverlayOwnChatProvider, PageCoveredProvider } from '@ferretry/app/testing/router';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { ChatScreen } from '../../../../app/chat/chat-screen.tsx';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { documentDraftStore } from '../../../../app/composer/drafts.ts';
import { keepWords } from '../../../../app/composer/keep-words.ts';
import { AgendaConversationPanel } from '../../../../app/slots/agenda-conversation-panel.tsx';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { ferretSummary } from '../../../support/app/ferret-view.ts';
import { pageClock } from '../../../support/app/page-clock.ts';

ensureDom();
const clock = pageClock();

const client = () =>
  fakeClient(
    {
      'GET /v1/ferrets/:ferretId': call => ferretSummary(call.params['ferretId'] ?? ''),
      'GET /v1/ferrets/:ferretId/sends': () => ({ sends: [] }),
      'GET /v1/ferrets/:ferretId/queue': () => ({ messages: [] }),
      'GET /v1/ferrets/:ferretId/question': () => ({ question: null }),
    },
    'alpha',
  );

const setViewport = (width: number, height: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport(
    {
      width,
      height,
    },
  );
const wide = { width: window.innerWidth, height: window.innerHeight };

let mounted: Mounted | undefined;
afterEach(async () => {
  setViewport(wide.width, wide.height);
  await interact(() => {
    for (const item of [undefined, 'A5', 'A6']) box(item)?.replaceDraft('', { focus: false });
  });
  await mounted?.unmount();
  mounted = undefined;
});

const box = (item?: string) => composerQuoteTarget(daemonFerretScope({ daemonId: 'alpha' }, 'f1', item));
const type = async (item: string | undefined, words: string) => {
  await interact(() => must(box(item), 'the box').replaceDraft(words, { focus: false }));
};

/** The item's own page, as it goes: it lets the words of its box go on in the chat. */
function ClosesOntoChat({ ask }: { readonly ask: string }) {
  useLayoutEffect(() => () => box(ask)?.goOnIn?.(daemonFerretScope({ daemonId: 'alpha' }, 'f1')), [ask]);
  return null;
}

interface Given {
  /** The item that stands over the chat; none: the chat alone. */
  readonly item?: object | undefined;
  readonly over?: string | null;
  /** It is closed onto the chat when it goes. */
  readonly closes?: boolean;
}
/** The chat of f1, and an item over it, as the shell's frame draws them. */
const page = ({ item, over = 'alpha/f1', closes = false }: Given) => (
  <ConversationClientProvider client={shared}>
    <PageCoveredProvider value={item !== undefined}>
      <ChatScreen params={{ ferret: 'f1' }} />
    </PageCoveredProvider>
    {item === undefined ? null : (
      <CloseOverlayProvider value={() => undefined}>
        <OverlayOwnChatProvider value={over}>
          <div data-sheet="">
            <AgendaConversationPanel
              {...({ ferret: 'f1', ask: 'A5', topic: 'Slow shop page', ...item } as unknown as PanelProps)}
            />
            {closes ? <ClosesOntoChat ask={item.ask ?? 'A5'} /> : null}
          </div>
        </OverlayOwnChatProvider>
      </CloseOverlayProvider>
    )}
  </ConversationClientProvider>
);
let shared = client();
const settle = () => clock.wait(100);
const open = async (given: Given): Promise<void> => {
  shared = client();
  mounted = await mount(page({}));
  await settle();
  await draw(given);
};
const draw = async (given: Given): Promise<void> => {
  await mounted?.render(page(given));
  await settle();
};
const q = (selector: string) => mounted?.container.querySelector<HTMLElement>(selector) ?? null;
const here = () => must(q('[data-chat-foot="here"]'), 'the box that stands there');
const waits = () => here().querySelector('[data-chat-waits]');

describe('one message box', () => {
  test('the chat alone: its own box, and nothing of an item', async () => {
    await open({});
    expect(here().hasAttribute('data-session-input')).toBe(true);
    expect(q('[data-ask-reply]')).toBeNull();
  });

  test('an item over it: its box stands at the foot of the chat, not in the sheet, and the chat’s own is out of reach', async () => {
    await open({ item: {} });
    expect(here().querySelector('main[data-embedded]')).not.toBeNull();
    expect(q('[data-sheet] .fy-composer')).toBeNull();
    expect(here().querySelector('[data-item-sign]')).not.toBeNull();
    expect(here().textContent).not.toMatch(/To:|Write to the chat|Reply to:/u);
    const away = must(q('[data-chat-foot="away"]'), 'the chat’s own box');
    expect(away.hasAttribute('data-session-input')).toBe(true);
    expect(away.hasAttribute('inert')).toBe(true);
    expect(here().hasAttribute('inert')).toBe(false);
    // The answers of that item stand in the item, right above: not a second time over the box.
    expect(q('[data-dock-place="chat-answers"]')).toBeNull();
    await draw({});
    expect(here().hasAttribute('data-session-input')).toBe(true);
    expect(here().hasAttribute('inert')).toBe(false);
    expect(q('[data-dock-place="chat-answers"]')).not.toBeNull();
  });

  test('the words of the two never mix: what waits in the chat’s box when an item opens stays there, is said, and is there again after it', async () => {
    await open({});
    await type(undefined, 'for the chat');
    await draw({ item: {} });
    expect(box('A5')?.draft(), 'the item takes nothing along').toBe('');
    expect(waits()?.getAttribute('aria-label')).toBe('Unsent words wait in the chat');
    await type('A5', 'for the item');
    // What is quoted now goes where the words go.
    expect(getForegroundPinScope()).toEqual({ daemonId: 'alpha', ferretId: 'f1', item: 'A5' });
    expect([box()?.draft(), box('A5')?.draft()]).toEqual(['for the chat', 'for the item']);
    await draw({});
    expect(getForegroundPinScope()).toEqual({ daemonId: 'alpha', ferretId: 'f1' });
    expect(here().hasAttribute('data-session-input')).toBe(true);
    expect(box()?.draft()).toBe('for the chat');
  });

  test('closed with words begun: they go on in the chat’s box, behind what waits there, and the item’s box is empty when it opens again', async () => {
    await open({});
    await type(undefined, 'for the chat');
    await draw({ item: {}, closes: true });
    await type('A5', 'half a thought');
    await draw({});
    expect(box()?.draft()).toBe('for the chat\n\nhalf a thought');
    expect(box()?.begunAt?.(), 'begun under the item: never taken for the answer of another').toBeUndefined();
    const chat = daemonFerretScope({ daemonId: 'alpha' }, 'f1');
    const item = daemonFerretScope({ daemonId: 'alpha' }, 'f1', 'A5');
    expect([documentDraftStore.load(chat), documentDraftStore.load(item)]).toEqual([
      'for the chat\n\nhalf a thought',
      '',
    ]);
    // What was still being said into it follows the words.
    await interact(() => void keepWords(documentDraftStore, item, 'and the rest'));
    expect(box()?.draft()).toBe('for the chat\n\nhalf a thought and the rest');
    await draw({ item: {}, closes: true });
    expect(box('A5')?.draft()).toBe('');
    // It is open again: what is said into it is its own.
    await interact(() => void keepWords(documentDraftStore, item, 'yes'));
    expect([box('A5')?.draft(), box()?.draft()]).toEqual(['yes', 'for the chat\n\nhalf a thought and the rest']);
  });

  test('closed while its words go with an answer that is not counted yet: they stay with the item, and no second copy stands in the chat', async () => {
    await open({ item: {}, closes: true });
    await type('A5', 'only on Monday');
    let counted: (() => void) | undefined;
    await interact(() => {
      counted = box('A5')?.messageWith?.({ choice: 'yes' });
    });
    expect(counted).toBeDefined();
    await draw({});
    expect(box()?.draft()).toBe('');
  });

  test('the next item has a box of its own, never the last one emptied: words typed a moment ago are kept with the item they were for', async () => {
    await open({ item: {} });
    await type('A5', 'about the shop');
    const last = must(here().querySelector('.fy-composer'), 'the box of the first item');
    await draw({ item: { ask: 'A6', topic: 'Old pictures' } });
    expect(box('A6')?.draft()).toBe('');
    expect(box('A5'), 'the first item’s box is gone').toBeNull();
    expect(last.isConnected).toBe(false);
  });

  test('an item that ends while somebody writes keeps the words, and its box is a reply to the ferret', async () => {
    await open({ item: {} });
    await type('A5', 'one more thing');
    await draw({ item: { closed: true, topic: 'Slow shop page, solved' } });
    expect(box('A5')?.draft()).toBe('one more thing');
    await type('A5', '');
    expect(here().querySelector('[data-placeholder]')?.getAttribute('data-placeholder')).toMatch(/^Reply to /u);
  });

  test('an item with buttons invites other words; one that wants words says so', async () => {
    await open({ item: { answersGoTo: 'ferret' } });
    const hint = () => here().querySelector('[data-placeholder]')?.getAttribute('data-placeholder');
    expect(hint()).toBe('Or say what you want instead');
    await draw({ item: { ask: 'A6' } });
    expect(hint()).toBe('Answer this item');
    // What its Send takes along, or asks for, in the item's own words; a closed item has nothing to send.
    const answerForm = () => undefined;
    await draw({ item: { answersGoTo: 'ferret', answerForm, fields: 'filled', says: 'Sends your 3 answers' } });
    expect(hint()).toBe('Sends your 3 answers');
    await draw({ item: { answersGoTo: 'ferret', says: 'Sends your 3 answers' } });
    expect(hint(), 'its Send answers nothing').toBe('Or say what you want instead');
  });

  test('"or just send" is said only while Send is awake with an empty box', async () => {
    const hint = () => here().querySelector('[data-placeholder]')?.getAttribute('data-placeholder');
    const asleep = () => must(here().querySelector('[data-composer-send]'), 'Send').hasAttribute('disabled');
    const answerForm = () => undefined;
    const item = { answersGoTo: 'ferret' as const, answerForm };
    // A to-do, or a form with nothing filled in: Send has nothing to take along.
    await open({ item: { ...item, fields: 'empty' } });
    expect([hint(), asleep()]).toEqual(['Or say what you want instead', true]);
    for (const fields of ['before', 'filled'] as const) {
      await draw({ item: { ...item, fields } });
      expect([hint(), asleep()], fields).toEqual(['Add words, or just send', false]);
    }
  });

  test('the chat under it comes late, or goes for a moment: the same box moves, with its words, its file on the way up and the caret', async () => {
    shared = client();
    const late = (chat: boolean) => (
      <ConversationClientProvider client={shared}>
        {chat ? (
          <PageCoveredProvider value={true}>
            <ChatScreen params={{ ferret: 'f1' }} />
          </PageCoveredProvider>
        ) : null}
        <CloseOverlayProvider key="over" value={() => undefined}>
          <OverlayOwnChatProvider value="alpha/f1">
            <div data-sheet="">
              <AgendaConversationPanel
                {...({ ferret: 'f1', ask: 'A5', topic: 'Slow shop page' } as unknown as PanelProps)}
              />
            </div>
          </OverlayOwnChatProvider>
        </CloseOverlayProvider>
      </ConversationClientProvider>
    );
    mounted = await mount(late(false));
    await settle();
    const form = must(q('[data-sheet] .fy-composer'), 'the box in the sheet');
    const input = must(form.querySelector<HTMLInputElement>('input[type="file"]'), 'the file input');
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'lake.txt')] });
    await interact(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    await interact(() => must(box('A5'), 'the box').replaceDraft('half a word'));
    const field = document.activeElement;
    expect(form.contains(field)).toBe(true);
    const tray = () => form.textContent?.includes('lake.txt');
    expect(tray()).toBe(true);
    for (const chat of [true, false, true]) {
      await mounted.render(late(chat));
      await settle();
      expect(q(`${chat ? '[data-chat-foot="here"]' : '[data-sheet]'} .fy-composer`), `the chat is there: ${chat}`).toBe(
        form,
      );
      expect(box('A5')?.draft()).toBe('half a word');
      expect(tray()).toBe(true);
      expect(document.activeElement === field, `the caret, the chat is there: ${chat}`).toBe(true);
    }
  });

  test('the box is on the page before anything in it measures itself, so a plain one with kept lines opens as high as they are', async () => {
    writeMdComposePref('off');
    const measured: boolean[] = [];
    const height = rememberOwn(HTMLElement.prototype, 'scrollHeight');
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this instanceof HTMLTextAreaElement) measured.push(this.isConnected);
        return 0;
      },
    });
    try {
      await open({ item: {} });
    } finally {
      height();
      writeMdComposePref('on');
    }
    expect(measured.length).toBeGreaterThan(0);
    expect(measured).not.toContain(false);
  });

  test('a phone: the chat’s head is out of reach while an item is open, and in use again in the step that takes it away', async () => {
    setViewport(390, 844);
    await open({});
    const inUse = () => must(q('[data-ferret-header]'), 'the head').closest('[inert]') === null;
    expect(inUse(), 'the chat alone').toBe(true);
    for (const over of ['alpha/f1', 'alpha/f2']) {
      await draw({ item: {}, over });
      expect(inUse(), 'an item over it').toBe(false);
      // No wait: the page is not a moment without its head once the item is gone.
      await mounted?.render(page({}));
      expect(inUse(), 'the item gone, however it went').toBe(true);
    }
  });

  test('a wide screen, also a tablet turned with the item open: the head beside it is in use', async () => {
    const crossings = new Set<() => void>();
    const media = rememberOwn(window, 'matchMedia');
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: false,
        addEventListener: (_: string, listener: () => void) => crossings.add(listener),
        removeEventListener: (_: string, listener: () => void) => crossings.delete(listener),
      }),
    });
    try {
      setViewport(390, 844);
      await open({ item: {} });
      const inUse = () => must(q('[data-ferret-header]'), 'the head').closest('[inert]') === null;
      expect(inUse(), 'a phone').toBe(false);
      await interact(() => {
        setViewport(1280, 800);
        for (const each of crossings) each();
      });
      expect(inUse(), 'turned').toBe(true);
      await mounted?.unmount();
      mounted = undefined;
    } finally {
      media();
    }
  });

  test('over another page (the Inbox, another ferret’s chat) the item keeps a box of its own', async () => {
    for (const over of [null, 'alpha/f2']) {
      await open({ item: {}, over });
      expect(q('[data-sheet] main[data-embedded]')).not.toBeNull();
      expect(q('[data-session-input][data-chat-foot]')?.hasAttribute('inert')).toBe(true);
      await mounted?.unmount();
      mounted = undefined;
    }
  });
});
