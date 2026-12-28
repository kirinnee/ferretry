import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import type { Route } from '../../../src/router/routes.ts';
import { phoneTitleOf } from '../../../src/shell/phone-title-bar.tsx';
import { type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf } from './frame-fixtures.tsx';

/**
 * THE PHONE'S TITLE BAR AND THE FIND FIELD (E2 gaps 30, 31). v4 names the page at the top of every phone page, with the
 * ferret list's button on its left and the theme's on its right, and its search is a bordered field with a magnifier.
 */

const manifest = manifestOf('inbox', {
  ui: {
    screens: [
      { id: 'inbox', path: 'inbox', nav: { label: 'Inbox', order: 1 } },
      { id: 'thread', path: 'thread/:ferret', nav: { label: 'Thread', order: 2 } },
      { id: 'projects', path: 'projects', nav: { label: 'Projects', order: 3 } },
      { id: 'mailbox', path: 'mailbox', nav: { label: 'Mailbox', order: 5 } },
      { id: 'item', path: 'item', nav: { label: 'Item', order: 4 } },
    ],
  },
});
const inbox = entryOf(
  manifest,
  provideToShell(
    implementApp(manifest, {
      build: () => ({
        screens: {
          inbox: () => <p>inbox page</p>,
          mailbox: () => (
            <div>
              <h1 className="sr-only">Mailbox</h1>
              <p>mailbox page</p>
            </div>
          ),
          thread: () => <p>thread page</p>,
          projects: () => (
            <div>
              <h1 id="own-title">Projects</h1>
              <h2 id="own-sub">Registered</h2>
            </div>
          ),
          item: () => <h1 id="own-title">Switch the booking page</h1>,
        },
      }),
    }),
    {},
  ),
);

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
const q = (selector: string): Element | null => view?.container.querySelector(selector) ?? null;

describe('the phone title bar', () => {
  test('E2 gap 31: a phone page names itself, and the bar has the theme button', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/inbox', viewport: 'phone' });
    view = app.view;
    expect(q('[data-slot="phone-title"] h1')?.textContent).toBe('Inbox');
    expect(q('[data-slot="phone-title"] [data-page-theme-switch]')).not.toBeNull();
  });

  test("J12: a page heading with the bar's words is for screen readers only; the bar keeps the words on screen", async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/projects', viewport: 'phone' });
    view = app.view;
    expect(q('#own-title')?.hasAttribute('data-phone-title-duplicate')).toBe(true);
    expect(q('#own-title')?.tagName).toBe('H1');
    expect(q('#own-sub')?.hasAttribute('data-phone-title-duplicate')).toBe(false);
    expect(q('[data-slot="phone-title"] .fy-phone-title__text')?.textContent).toBe('Projects');
  });

  test('J12: a heading with other words (an opened item) and an already hidden one (the Inbox) are left alone', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/item', viewport: 'phone' });
    view = app.view;
    expect(q('#own-title')?.hasAttribute('data-phone-title-duplicate')).toBe(false);
    await view.unmount();
    const other = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/mailbox', viewport: 'phone' });
    view = other.view;
    expect(q('h1.sr-only')?.hasAttribute('data-phone-title-duplicate')).toBe(false);
  });

  test("J15: a computer's first page says only the computer's name in the bar, and its own heading is for screen readers", async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1', viewport: 'phone' });
    view = app.view;
    const bar = q('[data-slot="phone-title"] .fy-phone-title__text')?.textContent ?? '';
    const heading = q('.fy-home__head h1');
    expect(bar).not.toBe('Home');
    expect(bar).not.toBe('');
    expect(heading?.textContent).toBe(bar);
    expect(heading?.hasAttribute('data-phone-title-duplicate')).toBe(true);
  });

  test('J12: with no title to compare (a wide screen) nothing watches the page; on a phone the page is watched', async () => {
    const watched: Node[] = [];
    const Real = globalThis.MutationObserver;
    globalThis.MutationObserver = class extends Real {
      override observe(target: Node, options?: MutationObserverInit): void {
        watched.push(target);
        super.observe(target, options);
      }
    } as typeof MutationObserver;
    const mains = (): number => watched.filter(node => (node as Element).getAttribute?.('data-slot') === 'main').length;
    try {
      const wide = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/projects', viewport: 'wide' });
      view = wide.view;
      expect(mains(), 'wide: no observer on the page').toBe(0);
      await view.unmount();
      const phone = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/projects', viewport: 'phone' });
      view = phone.view;
      expect(mains(), 'phone: the page is watched').toBeGreaterThan(0);
    } finally {
      globalThis.MutationObserver = Real;
    }
  });

  test('J12: a wide screen marks nothing', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/projects', viewport: 'wide' });
    view = app.view;
    expect(q('#own-title')?.hasAttribute('data-phone-title-duplicate')).toBe(false);
  });

  test('E2 gap 31: a wide screen has no title bar (the nav already says where you are)', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/inbox', viewport: 'wide' });
    view = app.view;
    expect(q('[data-slot="phone-title"]')).toBeNull();
  });

  test("E2 gap 31: a ferret's own page keeps its own header, not a second title", async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/thread/f1', viewport: 'phone' });
    view = app.view;
    expect(q('[data-slot="phone-title"]')).toBeNull();
  });

  test('E2 gap 31: the title of each kind of page', () => {
    const screen = { plugin: 'inbox', id: 'inbox', path: 'inbox', label: 'Inbox' };
    const titles = (route: Route) => phoneTitleOf(route)?.title;
    expect(titles({ kind: 'home' })).toBe('Daemons');
    expect(titles({ kind: 'device-settings' })).toBe('Settings');
    expect(titles({ kind: 'daemon-settings', daemon: 'd1' })).toBe('Settings');
    expect(titles({ kind: 'screen', daemon: 'd1', screen, params: {} })).toBe('Inbox');
    expect(titles({ kind: 'screen', daemon: 'd1', screen, params: { ferret: 'f1' } })).toBeUndefined();
    expect(titles({ kind: 'not-found', path: '/x' })).toBeUndefined();
  });
});

describe('the Find field', () => {
  test('E2 gap 30: it is a bordered field with a magnifier and the word Find, and the key hint', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/inbox' });
    view = app.view;
    const find = q('.fy-search');
    expect(find?.querySelector('svg.fy-search__icon')).not.toBeNull();
    expect(find?.querySelector('.fy-search__label')?.textContent).toBe('Find');
    expect(find?.querySelector('kbd')).not.toBeNull();
  });
});
