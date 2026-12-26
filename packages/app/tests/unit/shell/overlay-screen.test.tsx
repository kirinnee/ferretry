import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { interact, type Mounted, must, pressKey } from '../../support/dom.ts';
import { usePageCovered } from '../../../src/index.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/** What a part of a page reads about its own place. */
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
      { id: 'list', path: 'agenda', layer: 'overlay', nav: { label: 'Agenda', order: 5 } },
      { id: 'item', path: 'agenda/:ferret/:ask', layer: 'overlay' },
    ],
  },
});
const half = provideToShell(
  implementApp(manifest, {
    build: () => ({
      screens: {
        page: () => (
          <div data-testid="page">
            <textarea data-testid="draft" />
            <Covered id="page-covered" />
            <a data-testid="open-list" href="/d/d1/agenda">
              open
            </a>
          </div>
        ),
        list: () => (
          <div data-testid="list">
            <Covered id="list-covered" />
            <a data-testid="open-item" href="/d/d1/agenda/f1/A3">
              A3
            </a>
          </div>
        ),
        item: ({ params }: { readonly params: Readonly<Record<string, string>> }) => (
          <p data-testid="item">item {params.ask}</p>
        ),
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
const boot = async (path: string) => {
  const app = await bootApp({ surfaces, machines: ['d1'], path });
  view = app.view;
  await settle();
  return app;
};

describe('an overlay screen', () => {
  test('opens OVER the page, which stays the same element with its draft, and X closes it back to the address', async () => {
    await boot('/d/d1/page');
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

  test("a link opened cold stands over the machine's home page, and X goes there", async () => {
    await boot('/d/d1/agenda/f1/A3');
    expect(q('item')?.textContent).toBe('item A3');
    expect(q('page')).toBeNull();
    await interact(() => must(document.querySelector<HTMLElement>('[data-overlay-close]'), 'X').click());
    await settle();
    expect(window.location.pathname).toBe('/d/d1');
    expect(overlay()).toBeNull();
  });
});
