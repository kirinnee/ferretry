import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { settleUntil } from '../../../src/testing/settle.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf } from './frame-fixtures.tsx';

/**
 * J14 (UI pass, 26 Dec 2026): ON A PHONE A PAGE INSIDE SETTINGS SAYS "‹ Logins" IN THE TITLE BAR. The way back to the list stands in the bar
 * where the bar's own name was; the page's own "‹ Settings" line, the machine line and the panel's second title are not drawn
 * any more (the panel title stays for screen readers). The list page and a wide screen keep what they had.
 */

const demo = manifestOf('demo', {
  ui: {
    screens: [
      { id: 'inbox', path: 'inbox', nav: { label: 'Inbox', order: 1 } },
      { id: 'item', path: 'item', layer: 'overlay' },
    ],
    settings: [{ id: 'one', label: 'Logins', order: 10, group: 'supervision' }],
  },
});
const demoEntry = entryOf(
  demo,
  provideToShell(
    implementApp(demo, {
      build: () => ({
        screens: { inbox: () => <p>inbox page</p>, item: () => <p>item page</p> },
        settings: { one: () => <p>one</p> },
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

describe('the title bar inside a Settings page (phone)', () => {
  test('a panel: the bar holds the way back with the panel name, the page draws none of its own', async () => {
    const app = await bootApp({
      surfaces: [demoEntry],
      machines: ['d1'],
      path: '/d/d1/settings/demo/one',
      viewport: 'phone',
    });
    view = app.view;
    const back = q('[data-slot="phone-title"] [data-slot="phone-title-back"] .fy-settings-back');
    expect(back?.textContent).toBe('‹ Logins');
    expect(back?.getAttribute('href')).toBe('/d/d1/settings');
    expect(back?.getAttribute('aria-label'), 'a screen reader hears where it leads').toBe('Back to Settings');
    expect(view.container.querySelectorAll('.fy-settings-back').length, 'one way back, not two').toBe(1);
    expect(q('.fy-settings-head .fy-settings-back'), 'none in the page head').toBeNull();
  });

  test('the list page and a wide screen have no way back in the bar', async () => {
    const list = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings', viewport: 'phone' });
    view = list.view;
    expect(q('.fy-settings-back')).toBeNull();
    await view.unmount();
    const wide = await bootApp({
      surfaces: [demoEntry],
      machines: ['d1'],
      path: '/d/d1/settings/demo/one',
      viewport: 'wide',
    });
    view = wide.view;
    expect(q('.fy-settings-back')).toBeNull();
  });

  test('the way back is in the NEW bar after an item opened over the page and closed again', async () => {
    const app = await bootApp({
      surfaces: [demoEntry],
      machines: ['d1'],
      path: '/d/d1/settings/demo/one',
      viewport: 'phone',
    });
    view = app.view;
    expect(q('[data-slot="phone-title-back"] .fy-settings-back')?.textContent).toBe('‹ Logins');
    const go = async (path: string): Promise<void> => {
      await interact(() => {
        window.history.pushState(null, '', path);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
    };
    await go('/d/d1/item');
    await settleUntil(() => q('[data-overlay-screen]') !== null, 'the item over the page', interact);
    await interact(() => document.body.querySelector<HTMLElement>('[data-overlay-close]')?.click());
    await settleUntil(() => q('[data-overlay-screen]') === null, 'the item closed', interact);
    await settleUntil(
      () => q('[data-slot="phone-title-back"] .fy-settings-back') !== null,
      'the way back in the bar again',
      interact,
    );
    expect(q('[data-slot="phone-title-back"] .fy-settings-back')?.textContent).toBe('‹ Logins');
    expect(view.container.querySelectorAll('.fy-settings-back').length, 'one way back, not two').toBe(1);
  });
});
