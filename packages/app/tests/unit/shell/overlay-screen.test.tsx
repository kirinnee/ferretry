import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { useReportUnsaved } from '../../../src/compose/unsaved-guard.tsx';
import { PageStripPlace, usePageCovered, usePageStripPlace } from '../../../src/index.ts';
import { useOverlayDaemon } from '../../../src/shell/overlay-layers.tsx';
import { useOwnOverlayHead } from '../../../src/shell/overlay-layers.tsx';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import type { LayoutOverrides } from '../../../src/layout/layout.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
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

/**
 * AN OVERLAY SCREEN (`ScreenDecl.layer: 'overlay'`): the address is the only truth, and the page the person was on stays MOUNTED under
 * it — the same element, with what was typed in it — until the overlay closes by its X, Escape or the browser's Back, each of which
 * leaves the address where it was. A link opened cold stands over the machine's home page.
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
        chat: () => (
          <div data-chat-of="d1/f1" data-testid="chat">
            <a data-testid="open-own-item" href="/d/d1/agenda/f1/A3">
              own
            </a>
            <a data-testid="open-other-ferret-item" href="/d/d1/agenda/f2/A4">
              other ferret
            </a>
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
          return (
            <div>
              <p data-testid="item">item {params.ask}</p>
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
    await boot('/d/d1/agenda/f1/A3', ['d1'], withMenu());
    expect(marked()).toEqual(['Agenda']);
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the overlay'), 'Escape'));
    await settle();
    expect(marked()).toEqual(home);
  });

  test("a link opened cold stands over the machine's home page, and Escape goes there", async () => {
    await boot('/d/d1/agenda/f1/A3');
    expect(q('item')?.textContent).toBe('item A3');
    expect(q('page')).toBeNull();
    await interact(() => pressKey(must(document.querySelector('[role="dialog"]'), 'the overlay'), 'Escape'));
    await settle();
    expect(window.location.pathname).toBe('/d/d1');
    expect(overlay()).toBeNull();
  });
});
