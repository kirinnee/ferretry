import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { useState } from 'react';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { provideToShell } from '../../../src/connect/provides.ts';
import { useReportUnsaved } from '../../../src/compose/unsaved-guard.tsx';
import { PageStripPlace, useNothingHere, usePageCovered, usePageStripPlace } from '../../../src/index.ts';
import { useOverlayDaemon } from '../../../src/shell/overlay-layers.tsx';
import { sideExpand } from '../../../src/shell/side-expand.ts';
import { useOwnOverlayHead, useSheetMenu } from '../../../src/shell/overlay-layers.tsx';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import type { LayoutOverrides } from '../../../src/layout/layout.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { Dialog } from '../../../src/ui/dialog.tsx';
import { interact, type Mounted, must, pressKey } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/** What a part of a page reads about its own place. */
/** The computer an overlay over this part is about (what the passkey prompt and the unlock line ask for). */
const OverFor = () => <i data-testid="over-for">{useOverlayDaemon() ?? 'none'}</i>;
/** Where a dictation of the page under would be drawn: over the item, at the foot of the sheet, or nowhere. */
const StripAt = () => {
  const place = usePageStripPlace();
  return (
    <i data-testid="strip-at">
      {place === null ? 'none' : place.closest('[data-item-box]') === null ? 'sheet' : 'item'}
    </i>
  );
};
const Covered = ({ id }: { readonly id: string }) => <i data-testid={id}>{usePageCovered() ? 'covered' : 'seen'}</i>;

/** A chat whose machine answers that it has no such ferret (the machine's own items carry a name that is none). */
const nobody = { answers: () => undefined as void };
const ChatOfNobody = () => {
  const [none, setNone] = useState(false);
  nobody.answers = () => setNone(true);
  useNothingHere(none);
  return <div data-testid="nobody">{none ? 'no such ferret' : 'reading'}</div>;
};

/** The Stop of a chat's head: it opens the window that asks, over whatever stands there. */
const StopButton = () => {
  const [asks, setAsks] = useState(false);
  return (
    <>
      <button data-over-item="" data-testid="stop" onClick={() => setAsks(true)} type="button">
        Stop
      </button>
      <Dialog ariaLabel="Stop?" onClose={() => setAsks(false)} open={asks} title="Stop?">
        <p data-testid="stop-window">It stops.</p>
      </Dialog>
    </>
  );
};

/** A chat that keeps the box of its ferret's item at its own foot (Conversation's `item-box.ts`): two boxes, one of them on the screen. */
const boxes = { item: true, here: 'item' as 'item' | 'chat', draw: () => undefined as void };
const ChatWithBoxes = () => {
  const [, draw] = useState(0);
  boxes.draw = () => draw(turn => turn + 1);
  return (
    <div className="fy-ferret-row" data-testid="row">
      <div data-chat-of="d1/f3" data-testid="chat">
        <a data-testid="open-own-item" href="/d/d1/agenda/f3/A5">
          own
        </a>
        <div data-chat-foot={boxes.item && boxes.here === 'item' ? 'away' : 'here'} />
        <div
          data-chat-foot={boxes.item && boxes.here === 'item' ? 'here' : 'away'}
          {...(boxes.item ? { 'data-ask-reply': '' } : {})}
        />
      </div>
    </div>
  );
};

/**
 * AN OVERLAY SCREEN (`ScreenDecl.layer: 'overlay'`): the address is the only truth, and the page the person was on stays MOUNTED under
 * it — the same element, with what was typed in it — until the overlay closes by its X, Escape or the browser's Back, each of which
 * leaves the address where it was. A link opened cold stands over the chat of the item's own ferret, or the machine's home page.
 */

const manifest = manifestOf('notes', {
  ui: {
    screens: [
      { id: 'page', path: 'page' },
      { id: 'chat', path: 'ferrets/:ferret/chat' },
      { id: 'list', path: 'agenda', layer: 'overlay', nav: { label: 'Agenda', order: 5 } },
      { id: 'item', path: 'agenda/:ferret/:ask', layer: 'overlay' },
    ],
  },
});
const half = provideToShell(
  implementApp(manifest, {
    build: () => ({
      screens: {
        chat: ({ params }: { readonly params: Readonly<Record<string, string>> }) =>
          params.ferret === 'nobody' ? (
            <ChatOfNobody />
          ) : params.ferret === 'f3' ? (
            <ChatWithBoxes />
          ) : (
            <div className="fy-ferret-row" data-testid="row">
              <div data-chat-of="d1/f1" data-testid="chat">
                <button data-over-item="" data-side-toggle="" data-testid="side-toggle" type="button">
                  panel
                </button>
                <StopButton />
                <button data-testid="head-menu" type="button">
                  menu
                </button>
                <a data-testid="open-own-item" href="/d/d1/agenda/f1/A3">
                  own
                </a>
                <a data-testid="open-other-ferret-item" href="/d/d1/agenda/f2/A4">
                  other ferret
                </a>
              </div>
              <aside className="fy-ferret-side" data-testid="side">
                <button data-testid="side-button" type="button">
                  in the panel
                </button>
              </aside>
            </div>
          ),
        page: () => {
          useReportUnsaved(true);
          return (
            <div data-testid="page">
              <textarea data-testid="draft" />
              <Covered id="page-covered" />
              <StripAt />
              <OverFor />
              <a data-testid="open-other" href="/d/d2/agenda/f9/A7">
                other
              </a>
              <a data-testid="open-list" href="/d/d1/agenda">
                open
              </a>
            </div>
          );
        },
        list: () => (
          <div data-testid="list">
            <Covered id="list-covered" />
            <a data-testid="open-item" href="/d/d1/agenda/f1/A3">
              A3
            </a>
          </div>
        ),
        item: ({ params }: { readonly params: Readonly<Record<string, string>> }) => {
          useOwnOverlayHead();
          const openMenu = useSheetMenu();
          return (
            <div>
              <p data-testid="item">item {params.ask}</p>
              {openMenu === undefined ? null : (
                <button data-testid="sheet-menu" onClick={openMenu} type="button">
                  menu
                </button>
              )}
              <a data-testid="open-card" href="/d/d1/ferrets/f2/chat">
                card
              </a>
              <div data-item-box="">
                <PageStripPlace />
              </div>
              <a data-testid="next-item-other-ferret" href="/d/d1/agenda/f2/A9">
                next
              </a>
              {/* A suggestion list that answers Escape by shutting itself, and only that. */}
              <textarea
                data-testid="box"
                onKeyDown={event => {
                  if (event.key === 'Escape' && event.currentTarget.value === '/') event.preventDefault();
                }}
              />
            </div>
          );
        },
      },
    }),
  }),
  {},
);
const surfaces = [entryOf(manifest, half)];

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const q = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const overlay = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-overlay-screen]');
/** A device whose menu holds the list. The built-in layout's panels are not installed here and would refuse the whole layout, so they are cleared. */
const withMenu = () => {
  const storage = memoryStore();
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      nav: { side: 'left', style: 'list', items: ['list', 'settings'] },
      side: { holds: 'panels' },
      phone: { nav: { side: 'bottom', items: ['list', 'settings'] } },
      panels: { 'ferret.side': [] },
      'composer.tools': [],
    } as LayoutOverrides),
  );
  return storage;
};
const boot = async (path: string, machines = ['d1'], storage?: ReturnType<typeof withMenu>) => {
  const app = await bootApp({ surfaces, machines, path, ...(storage === undefined ? {} : { storage }) });
  view = app.view;
  await settle();
  return app;
};

describe('an overlay screen', () => {
  test('opens OVER the page, which stays the same element with its draft, and X closes it back to the address', async () => {
    await boot('/d/d1/page');
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    expect(overlay()?.className, 'over an ordinary page the whole sheet stands').not.toContain('fy-overlay--over-chat');
    await interact(() => window.history.back());
    await settle();
    const draft = must(q('draft'), 'the draft') as HTMLTextAreaElement;
    draft.value = 'half a thought';
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/agenda');
    expect(overlay()?.getAttribute('data-overlay-screen')).toBe('notes.list');
    expect(q('list')).not.toBeNull();
    expect(q('draft'), 'the same element, not a new one').toBe(draft);
    expect((q('draft') as HTMLTextAreaElement).value).toBe('half a thought');
    await interact(() => must(document.querySelector<HTMLElement>('[data-overlay-close]'), 'X').click());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/page');
    expect(overlay()).toBeNull();
    expect(q('draft')).toBe(draft);
  });

  test('an item opens inside it, and each Back or Escape is exactly one step: item, list, then closed', async () => {
    await boot('/d/d1/page');
    const draft = must(q('draft'), 'the draft');
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    await interact(() => must(q('open-item'), 'the item link').click());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/agenda/f1/A3');
    expect(q('item')?.textContent).toBe('item A3');
    await interact(() => window.history.back());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/agenda');
    expect(q('list')).not.toBeNull();
    await interact(() => window.history.back());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/page');
    expect(overlay()).toBeNull();
    expect(q('draft')).toBe(draft);
  });

  test('item, card, Back, then Escape: closing shows what stood there BEFORE the Agenda, never the card', async () => {
    await boot('/d/d1/ferrets/f1/chat');
    await interact(() => must(q('open-own-item'), 'the item link').click());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/agenda/f1/A3');
    // A card is an ordinary page (here another ferret's chat stands for it): for a moment it is the page last on screen.
    await interact(() => must(q('open-card'), 'the card link').click());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/ferrets/f2/chat');
    await interact(() => window.history.back());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/agenda/f1/A3');
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the overlay'), 'Escape'));
    await settle();
    expect(window.location.pathname).toBe('/d/d1/ferrets/f1/chat');
    expect(overlay()).toBeNull();
  });

  test("Escape closes it by taking its steps out, so the next Back is the page's own", async () => {
    await boot('/d/d1/page');
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    await interact(() => must(q('open-item'), 'the item link').click());
    await settle();
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the overlay'), 'Escape'));
    await settle();
    expect(window.location.pathname).toBe('/d/d1/page');
    expect(overlay()).toBeNull();
  });

  test('the page under it knows it is covered, the overlay itself is not, and closing gives the page back', async () => {
    await boot('/d/d1/page');
    expect(q('page-covered')?.textContent).toBe('seen');
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    expect(q('page-covered')?.textContent).toBe('covered');
    expect(q('list-covered')?.textContent).toBe('seen');
    await interact(() => must(document.querySelector<HTMLElement>('[data-overlay-close]'), 'X').click());
    await settle();
    expect(q('page-covered')?.textContent).toBe('seen');
  });

  test('what still runs on the page under has a place in the overlay: the foot of the sheet, and the item’s own when it offers one', async () => {
    await boot('/d/d1/page');
    const at = () => q('strip-at')?.textContent;
    expect(at()).toBe('none');
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    expect(at()).toBe('sheet');
    await interact(() => must(q('open-item'), 'the item link').click());
    await settle();
    expect(at()).toBe('item');
    await interact(() => window.history.back());
    await settle();
    expect(at()).toBe('sheet');
    await interact(() => window.history.back());
    await settle();
    expect(at()).toBe('none');
  });

  test('on a phone the title bar is not drawn while it is open, and come back after (the status strip above stays)', async () => {
    const app = await bootApp({ surfaces, machines: ['d1'], path: '/d/d1/page', viewport: 'phone' });
    view = app.view;
    await settle();
    expect(document.querySelector('[data-slot="phone-title"]')).not.toBeNull();
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    expect(document.querySelector('[data-slot="phone-title"]')).toBeNull();
    expect(document.querySelector('[data-slot="status"]')).not.toBeNull();
    await interact(() => must(document.querySelector<HTMLElement>('[data-overlay-close]'), 'X').click());
    await settle();
    expect(document.querySelector('[data-slot="phone-title"]')).not.toBeNull();
  });

  test('on a phone the sheet draws its own Menu button (the title bar it covers had it), and it opens the drawer; a wide sheet draws none', async () => {
    const app = await bootApp({ surfaces, machines: ['d1'], path: '/d/d1/page', viewport: 'phone' });
    view = app.view;
    await settle();
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    expect(document.querySelector('[data-slot="phone-title"]')).toBeNull();
    const menu = must(
      document.querySelector<HTMLElement>('.fy-overlay [data-overlay-menu]'),
      'the sheet’s Menu button',
    );
    expect(menu.getAttribute('aria-label')).toBe('Menu');
    expect(document.querySelector('.fy-drawer--overlay')).toBeNull();
    await interact(() => menu.click());
    await settle();
    expect(document.querySelector('.fy-drawer--overlay')).not.toBeNull();
    await view.unmount();
    const wide = await bootApp({ surfaces, machines: ['d1'], path: '/d/d1/page' });
    view = wide.view;
    await settle();
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    expect(document.querySelector('.fy-overlay')).not.toBeNull();
    expect(document.querySelector('[data-overlay-menu]')).toBeNull();
  });

  test('a screen with its own head (an item, the Inbox) gets the way to the drawer from the sheet and the frame draws no Menu line of its own; wide there is none', async () => {
    const app = await bootApp({ surfaces, machines: ['d1'], path: '/d/d1/page', viewport: 'phone' });
    view = app.view;
    await settle();
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    await interact(() => must(q('open-item'), 'the link').click());
    await settle();
    expect(document.querySelector('.fy-overlay__menu-row'), 'no line of its own').toBeNull();
    expect(
      document.querySelector('.fy-overlay [data-overlay-menu]'),
      'the frame draws no button over a head of its own',
    ).toBeNull();
    expect(document.querySelector('.fy-drawer--overlay')).toBeNull();
    await interact(() => must(q('sheet-menu'), 'the item’s own Menu').click());
    await settle();
    expect(document.querySelector('.fy-drawer--overlay')).not.toBeNull();
    await view.unmount();
    const wide = await bootApp({ surfaces, machines: ['d1'], path: '/d/d1/page' });
    view = wide.view;
    await settle();
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    await interact(() => must(q('open-item'), 'the link').click());
    await settle();
    expect(document.querySelector('[data-testid="sheet-menu"]')).toBeNull();
  });

  test('an item opened from the list takes focus into the sheet (not the page), and Back gives the list its scroll place back', async () => {
    await boot('/d/d1/page');
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    const body = must(document.querySelector<HTMLElement>('.fy-overlay__body'), 'the body');
    await interact(() => {
      body.scrollTop = 120;
      body.dispatchEvent(new Event('scroll'));
    });
    const link = must(q('open-item'), 'the item link');
    link.focus();
    await interact(() => link.click());
    await settle();
    expect(q('item')?.textContent).toBe('item A3');
    const sheet = must(document.querySelector<HTMLElement>('[role="dialog"]'), 'the sheet');
    expect(document.activeElement, 'focus is in the sheet, on its container').toBe(sheet);
    await interact(() => window.history.back());
    await settle();
    expect(q('list')).not.toBeNull();
    expect(must(document.querySelector<HTMLElement>('.fy-overlay__body'), 'the body again').scrollTop).toBe(120);
  });

  test("an item over a chat, its own ferret's or another's, covers only that chat's column (the owner, 26 Dec 2026: \"the overlay should only overlay the chat segment, not the side panel too\"); a page with no chat under it keeps the whole sheet", async () => {
    await boot('/d/d1/ferrets/f1/chat');
    await interact(() => must(q('open-own-item'), 'the link').click());
    await settle();
    expect(overlay()?.className).toContain('fy-overlay--over-chat');
    expect(q('chat'), 'the chat stays mounted under it').not.toBeNull();
    // The NEXT item belongs to another ferret: the sheet keeps its size until it is closed (it was opened over this chat).
    await interact(() => must(q('next-item-other-ferret'), 'the next item link').click());
    await settle();
    expect(q('item')?.textContent).toBe('item A9');
    expect(overlay()?.className).toContain('fy-overlay--over-chat');
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the sheet'), 'Escape'));
    await settle();
    expect(overlay()).toBeNull();
    await interact(() => must(q('open-other-ferret-item'), 'the other ferret link').click());
    await settle();
    expect(overlay()?.className, "another ferret's item opened over this chat is the chat column's too").toContain(
      'fy-overlay--over-chat',
    );
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the sheet'), 'Escape'));
    await settle();
    expect(overlay()).toBeNull();
  });

  test('an item opened over a page with no chat under it keeps the whole sheet', async () => {
    await boot('/d/d1/page');
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    expect(overlay()?.className).not.toContain('fy-overlay--over-chat');
  });

  // ---- THE SHEET OVER A CHAT'S COLUMN (the owner, 26 Dec 2026): the layout is faked, as a unit tier has none ----
  type Box = { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  const asRect = (b: Box): DOMRect =>
    ({ ...b, x: b.left, y: b.top, right: b.left + b.width, bottom: b.top + b.height, toJSON: () => ({}) }) as DOMRect;
  const faked: { chat: Box; row: Box; foot?: Box | undefined } = {
    chat: { left: 0, top: 0, width: 0, height: 0 },
    row: { left: 0, top: 0, width: 0, height: 0 },
  };
  const putRectBack = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
  const putMatchMediaBack = rememberOwn(window, 'matchMedia');
  /** The buttons of the chat's head, side by side. */
  const HEAD_AT: Readonly<Record<string, number>> = { 'side-toggle': 300, stop: 400, 'head-menu': 500 };
  const pressAt = async (scrim: HTMLElement, clientX: number): Promise<void> => {
    await interact(() => void scrim.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX, clientY: 20 })));
  };
  const fakeLayout = (chat: Box, row: Box = { left: 280, top: 0, width: 1000, height: 800 }, phone = false) => {
    faked.chat = chat;
    faked.row = row;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-chat-of')) return asRect(faked.chat);
      if (this.dataset['chatFoot'] === 'here' && faked.foot !== undefined) return asRect(faked.foot);
      if (this.classList.contains('fy-overlay') && faked.foot !== undefined)
        return asRect({ left: 0, top: 0, width: 1280, height: 800 });
      if (this.classList.contains('fy-ferret-row')) return asRect(faked.row);
      const left = HEAD_AT[this.dataset['testid'] ?? ''];
      if (left !== undefined) return asRect({ left, top: 10, width: 40, height: 28 });
      return asRect({ left: 0, top: 0, width: 0, height: 0 });
    };
    window.matchMedia = ((query: string) => ({
      matches: phone && query.includes('max-width'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      onchange: null,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  };
  const unfake = () => {
    faked.foot = undefined;
    boxes.item = true;
    boxes.here = 'item';
    putRectBack();
    putMatchMediaBack();
    sideExpand.set(false);
  };
  const reMeasure = async () => {
    await interact(() => window.dispatchEvent(new Event('resize')));
    await settle();
  };
  const panelOf = () => must(document.querySelector<HTMLElement>('.fy-overlay__panel'), 'the sheet');
  const COLUMN: Box = { left: 280, top: 32, width: 600, height: 768 };

  describe('over a chat column, with its layout faked', () => {
    afterEach(unfake);

    test("an own item and another ferret's item stand over the chat's column: its left, width and foot; not modal", async () => {
      fakeLayout(COLUMN);
      await boot('/d/d1/ferrets/f1/chat');
      await interact(() => must(q('open-own-item'), 'the link').click());
      await settle();
      const frame = must(overlay(), 'the frame');
      expect(frame.className).toContain('fy-overlay--over-chat');
      expect(frame.style.getPropertyValue('--fy-chat-left')).toBe('280px');
      expect(frame.style.getPropertyValue('--fy-chat-width')).toBe('600px');
      // From the top of the column: the item covers the chat's head and tabs too.
      expect(frame.style.getPropertyValue('--fy-chat-top')).toBe('0px');
      expect(panelOf().getAttribute('aria-modal'), 'beside a side panel nothing is modal').toBeNull();
      await interact(() => must(q('next-item-other-ferret'), 'the next item link').click());
      await settle();
      expect(overlay()?.className, "another ferret's item over the same chat is the same column").toContain(
        'fy-overlay--over-chat',
      );
      expect(panelOf().getAttribute('aria-modal')).toBeNull();
    });

    test('the column follows the panel: a new width at the next measure moves the sheet', async () => {
      fakeLayout(COLUMN);
      await boot('/d/d1/ferrets/f1/chat');
      await interact(() => must(q('open-own-item'), 'the link').click());
      await settle();
      // The same frame measured again changes nothing (the same numbers keep the same state).
      await reMeasure();
      expect(must(overlay(), 'the frame').style.getPropertyValue('--fy-chat-width')).toBe('600px');
      fakeLayout({ ...COLUMN, width: 480 });
      await reMeasure();
      expect(must(overlay(), 'the frame').style.getPropertyValue('--fy-chat-width')).toBe('480px');
    });

    test('a window with the side panel BELOW the chat measures the chat box height: less than 420 px is the whole sheet, modal', async () => {
      fakeLayout({ ...COLUMN, height: 300 });
      await boot('/d/d1/ferrets/f1/chat');
      await interact(() => must(q('open-own-item'), 'the link').click());
      await settle();
      expect(must(overlay(), 'the frame').className).not.toContain('fy-overlay--over-chat');
      expect(panelOf().getAttribute('aria-modal')).toBe('true');
      fakeLayout({ ...COLUMN, height: 500 });
      await reMeasure();
      expect(must(overlay(), 'the frame').className, 'room again: the chat column').toContain('fy-overlay--over-chat');
    });

    test('a phone keeps the sheet and its trap as before: modal even for an own item, and another ferret’s item keeps the whole sheet', async () => {
      fakeLayout(COLUMN, undefined, true);
      await boot('/d/d1/ferrets/f1/chat');
      await interact(() => must(q('open-own-item'), 'the link').click());
      await settle();
      expect(panelOf().getAttribute('aria-modal'), 'modal on a phone').toBe('true');
      await interact(() => pressKey(panelOf(), 'Escape'));
      await settle();
      expect(overlay()).toBeNull();
      await interact(() => must(q('open-other-ferret-item'), 'the other ferret link').click());
      await settle();
      expect(must(overlay(), 'the frame').className, 'the whole sheet on a phone').not.toContain(
        'fy-overlay--over-chat',
      );
    });

    describe('ONE MESSAGE BOX: a chat that keeps the box of its item at its own foot', () => {
      const FOOT: Box = { left: 280, top: 700, width: 600, height: 100 };
      const openItem = async (phone = false, column = COLUMN) => {
        fakeLayout(column, undefined, phone);
        faked.foot = FOOT;
        await boot('/d/d1/ferrets/f3/chat');
        await interact(() => must(q('open-own-item'), 'the link').click());
        await settle();
      };
      const at = (edge: 'top' | 'bottom') => must(overlay(), 'the frame').style.getPropertyValue(`--fy-chat-${edge}`);

      test('the sheet ends above the box, follows it as it grows, and follows the one that stands there', async () => {
        await openItem();
        expect([at('top'), at('bottom')]).toEqual(['0px', '100px']);
        faked.foot = { ...FOOT, top: 640, height: 160 };
        await reMeasure();
        expect(at('bottom'), 'four lines were typed').toBe('160px');
        // The words go to the chat now: its own box stands there, less high.
        faked.foot = { ...FOOT, top: 720, height: 80 };
        boxes.here = 'chat';
        await interact(() => boxes.draw());
        await settle();
        expect(at('bottom')).toBe('80px');
        boxes.item = false;
        await interact(() => boxes.draw());
        await reMeasure();
        expect(at('bottom'), 'no box of the item there: down to the foot, as before').toBe('0px');
      });

      test('on a phone too the box is in reach, so nothing claims the rest is not', async () => {
        await openItem(true);
        expect(panelOf().getAttribute('aria-modal')).toBeNull();
        expect(at('bottom')).toBe('100px');
      });

      test('with a keyboard up the sheet takes the head of the chat as well, and still ends above the box', async () => {
        await openItem(true, { ...COLUMN, height: 370 });
        expect(must(overlay(), 'the frame').className).toContain('fy-overlay--over-chat');
        expect([at('top'), at('bottom')]).toEqual(['0px', '100px']);
      });
    });

    test('with the side column expanded the chat has no width: the sheet goes out of sight WITH the chat (hidden, inert, still mounted, nothing modal), and comes back at back to size', async () => {
      fakeLayout(COLUMN);
      await boot('/d/d1/ferrets/f1/chat');
      await interact(() => must(q('open-own-item'), 'the link').click());
      await settle();
      const box = must(q('box'), 'the item box') as HTMLTextAreaElement;
      box.value = 'unsent words';
      fakeLayout({ ...COLUMN, width: 0 }, { left: 280, top: 0, width: 1000, height: 800 });
      await reMeasure();
      const frame = must(overlay(), 'the frame is still mounted');
      expect(frame.style.visibility).toBe('hidden');
      expect(frame.hasAttribute('inert')).toBe(true);
      expect(panelOf().getAttribute('aria-modal'), 'nothing modal while hidden').toBeNull();
      expect(must(q('box'), 'the box is still there') as HTMLTextAreaElement).toBe(box);
      // Escape typed in the panel is the panel's own: it never closes the hidden sheet.
      await interact(() => pressKey(must(q('side-button'), 'the panel button'), 'Escape'));
      await settle();
      expect(overlay(), 'still open').not.toBeNull();
      fakeLayout(COLUMN);
      await reMeasure();
      expect(must(overlay(), 'the frame').style.visibility).toBe('');
      expect(must(overlay(), 'the frame').hasAttribute('inert')).toBe(false);
      expect(must(overlay(), 'the frame').className).toContain('fy-overlay--over-chat');
      expect((must(q('box'), 'the box') as HTMLTextAreaElement).value, 'the unsent words are kept').toBe(
        'unsent words',
      );
    });

    test('Escape typed in the side panel leaves the item open; Escape in the sheet closes it', async () => {
      fakeLayout(COLUMN);
      await boot('/d/d1/ferrets/f1/chat');
      await interact(() => must(q('open-own-item'), 'the link').click());
      await settle();
      await interact(() => pressKey(must(q('side-button'), 'the panel button'), 'Escape'));
      await settle();
      expect(overlay(), "Escape in the panel is the panel's own").not.toBeNull();
      await interact(() => pressKey(panelOf(), 'Escape'));
      await settle();
      expect(overlay(), 'Escape in the sheet closes it').toBeNull();
    });

    test("Tab leaves the sheet beside a side panel (no trap); a press on the scrim over the panel's own button presses THAT button and leaves the item open; elsewhere it closes", async () => {
      fakeLayout(COLUMN);
      await boot('/d/d1/ferrets/f1/chat');
      await interact(() => must(q('open-own-item'), 'the link').click());
      await settle();
      const toggle = must(q('side-toggle'), 'the panel button');
      let pressed = 0;
      toggle.addEventListener('click', () => {
        pressed += 1;
      });
      const scrim = must(document.querySelector<HTMLElement>('.fy-overlay__scrim'), 'the scrim');
      await pressAt(scrim, 310);
      await settle();
      expect(pressed, "the panel's button took the press").toBe(1);
      expect(overlay(), 'the item stays open').not.toBeNull();
      await pressAt(scrim, 600);
      await settle();
      expect(overlay(), 'a press anywhere else on the scrim closes it').toBeNull();
    });

    test('Stop in the chat’s head takes the first press through the sheet: its window opens, Escape shuts that window first, and the item stays; a press on an unmarked button closes the item', async () => {
      fakeLayout(COLUMN);
      await boot('/d/d1/ferrets/f1/chat');
      await interact(() => must(q('open-own-item'), 'the link').click());
      await settle();
      const scrim = must(document.querySelector<HTMLElement>('.fy-overlay__scrim'), 'the scrim');
      await pressAt(scrim, 410);
      await settle();
      expect(q('stop-window'), 'the first press opened the window that asks').not.toBeNull();
      expect(overlay(), 'the item stays open').not.toBeNull();
      await interact(() => pressKey(document.body, 'Escape'));
      await settle();
      expect([q('stop-window'), overlay() === null], 'Escape shut the window alone').toEqual([null, false]);
      await pressAt(scrim, 510);
      await settle();
      expect(overlay(), 'a button without the mark lies under the sheet').toBeNull();
    });

    test('an item opened while the side column is expanded takes "expanded" back', async () => {
      fakeLayout(COLUMN);
      await boot('/d/d1/ferrets/f1/chat');
      sideExpand.set(true);
      await interact(() => must(q('open-own-item'), 'the link').click());
      await settle();
      expect(sideExpand.get(), 'the person asked to see the item').toBe(false);
    });
  });

  test('Escape that only shuts a suggestion list does not close the Agenda, and the words stay; the next Escape closes it', async () => {
    await boot('/d/d1/page');
    await interact(() => must(q('open-list'), 'the link').click());
    await interact(() => must(q('open-item'), 'the item link').click());
    await settle();
    const box = must(q('box'), 'the box') as HTMLTextAreaElement;
    box.focus();
    box.value = '/';
    await interact(() => pressKey(box, 'Escape'));
    await settle();
    expect(overlay(), 'the suggestions shut, the Agenda stays').not.toBeNull();
    expect(box.value).toBe('/');
    box.value = 'words';
    await interact(() => pressKey(box, 'Escape'));
    await settle();
    expect(overlay()).toBeNull();
  });

  test("an item that carries its own head and X leaves the frame none: one head, one X; the list keeps the frame's", async () => {
    await boot('/d/d1/page');
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    expect(document.querySelectorAll('[data-overlay-close]')).toHaveLength(1);
    await interact(() => must(q('open-item'), 'the item link').click());
    await settle();
    expect(document.querySelectorAll('[data-overlay-close]')).toHaveLength(0);
  });

  test('opening it over a page with unsaved words asks nothing, and nothing is lost', async () => {
    await boot('/d/d1/page');
    const draft = must(q('draft'), 'the draft') as HTMLTextAreaElement;
    draft.value = 'unsaved';
    await interact(() => must(q('open-list'), 'the link').click());
    await settle();
    expect(document.body.textContent).not.toContain('Leave without saving?');
    expect(overlay()).not.toBeNull();
    await interact(() => window.history.back());
    await settle();
    expect(document.body.textContent).not.toContain('Leave without saving?');
    expect(window.location.pathname).toBe('/d/d1/page');
    expect(q('draft')).toBe(draft);
    expect(draft.value).toBe('unsaved');
  });

  test("an item of ANOTHER computer stands over this computer's page, and X returns to it", async () => {
    await boot('/d/d1/page', ['d1', 'd2']);
    const draft = must(q('draft'), 'the draft');
    await interact(() => must(q('open-other'), 'the other link').click());
    await settle();
    expect(window.location.pathname).toBe('/d/d2/agenda/f9/A7');
    expect(q('item')?.textContent).toBe('item A7');
    expect(q('draft'), 'the page of the first computer stays').toBe(draft);
    // What asks on behalf of "the computer on screen" (passkey prompt, unlock line) asks for the item's computer while it is open...
    expect(q('over-for')?.textContent).toBe('d2');
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the overlay'), 'Escape'));
    await settle();
    expect(window.location.pathname).toBe('/d/d1/page');
    // ...and for this computer again after it.
    expect(q('over-for')?.textContent).toBe('none');
  });

  test('the menu marks the place that is open over the page, and the page again after it closes', async () => {
    const marked = () =>
      [...document.querySelectorAll('.fy-nav__item[aria-current="page"]')].map(
        link => link.querySelector('.sr-only, .fy-nav__label')?.textContent,
      );
    await boot('/d/d1', ['d1'], withMenu());
    const home = marked();
    expect(home).not.toContain('Agenda');
    await view?.unmount();
    await boot('/d/d1/agenda', ['d1'], withMenu());
    expect(marked()).toEqual(['Agenda']);
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the overlay'), 'Escape'));
    await settle();
    expect(marked()).toEqual(home);
  });

  test('an item opened cold, or after a reload, stands over the chat of its own ferret, and Escape goes there', async () => {
    await boot('/d/d1/agenda/f1/A3');
    expect(q('item')?.textContent).toBe('item A3');
    expect(q('chat')).not.toBeNull();
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the overlay'), 'Escape'));
    await settle();
    expect(window.location.pathname).toBe('/d/d1/ferrets/f1/chat');
    expect(overlay()).toBeNull();
  });

  test('an item of the machine itself, or of a removed ferret, opened cold: its machine has no such ferret, so the home page stands under it and Escape goes there', async () => {
    await boot('/d/d1/agenda/nobody/A3');
    expect(q('nobody')?.textContent).toBe('reading');
    await interact(() => nobody.answers());
    await settle();
    expect(q('nobody')).toBeNull();
    expect(q('item')?.textContent, 'the item stays').toBe('item A3');
    // The next item is of a ferret that is there: what the sheet stands over does not change until it closes.
    await interact(() => must(q('next-item-other-ferret'), 'the next item').click());
    await settle();
    expect(q('chat')).toBeNull();
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the overlay'), 'Escape'));
    await settle();
    expect(window.location.pathname).toBe('/d/d1');
  });

  test('a chat that finds no such ferret stays when a person opened it, and says so itself', async () => {
    await boot('/d/d1/ferrets/nobody/chat');
    await interact(() => nobody.answers());
    await settle();
    expect(q('nobody')?.textContent).toBe('no such ferret');
    expect(window.location.pathname).toBe('/d/d1/ferrets/nobody/chat');
  });

  test('opened cold, the next item of another ferret keeps the first one’s chat under it, and Escape goes there', async () => {
    await boot('/d/d1/agenda/f1/A3');
    const chat = q('chat');
    await interact(() => must(q('next-item-other-ferret'), 'the next item').click());
    await settle();
    expect(q('item')?.textContent).toBe('item A9');
    expect(q('chat')).toBe(chat);
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the overlay'), 'Escape'));
    await settle();
    expect(window.location.pathname).toBe('/d/d1/ferrets/f1/chat');
  });

  test("a screen of no ferret opened cold stands over the machine's home page, and Escape goes there", async () => {
    await boot('/d/d1/agenda');
    expect(q('list')).not.toBeNull();
    expect(q('chat')).toBeNull();
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the overlay'), 'Escape'));
    await settle();
    expect(window.location.pathname).toBe('/d/d1');
    expect(overlay()).toBeNull();
  });
});
