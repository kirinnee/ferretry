import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { UnsavedHint } from '../../../src/compose/unsaved-guard.tsx';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * LEAVING SETTINGS FROM THE MAIN NAV ASKS (PR 3346 review): the guard is the frame's, so the left drawer's links, the phone's
 * bottom tabs and the command bar's places all ask before dropping a held draft, not only the links inside the Settings page.
 */

const demo = manifestOf('demo', {
  ui: {
    screens: [{ id: 'projects', path: 'projects', nav: { label: 'Projects', order: 1 } }],
    settings: [{ id: 'form', label: 'A form', order: 10, group: 'behaviour' }],
  },
});
const demoEntry = entryOf(
  demo,
  provideToShell(
    implementApp(demo, {
      build: () => ({
        screens: { projects: () => <p>projects page</p> },
        settings: { form: () => <UnsavedHint dirty /> },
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
const dialog = (): Element | null => document.querySelector('[role="dialog"]');
const click = async (element: Element | null): Promise<void> => {
  if (element === null) throw new Error('nothing to click');
  await interact(() => (element as HTMLElement).click());
  await settle();
};

describe('a dirty settings form, then the main nav', () => {
  test('a click on the left drawer asks "Leave without saving?" and Stay keeps the page', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings/demo/form' });
    view = app.view;
    expect(q('[data-unsaved-hint]')).not.toBeNull();
    await click(q('.fy-drawer a[href="/d/d1/projects"], .fy-nav a[href="/d/d1/projects"]'));
    expect(dialog()?.textContent).toContain('Leave without saving?');
    expect(window.location.pathname).toBe('/d/d1/settings/demo/form');
    await click(document.querySelector('[data-unsaved-keep]'));
    expect(window.location.pathname).toBe('/d/d1/settings/demo/form');
    await click(q('a[href="/d/d1/projects"]'));
    await click(document.querySelector('[data-unsaved-discard]'));
    expect(window.location.pathname).toBe('/d/d1/projects');
  });

  test('a tap on the phone bottom tab asks too', async () => {
    const storage = memoryStore();
    writeRecord(
      storage,
      APP_STORAGE.layout,
      storedOverrides({
        nav: { items: ['daemons', 'demo.projects', 'settings'] },
        'composer.tools': [],
        panels: { 'ferret.side': [] },
        side: { holds: 'none' },
        phone: { nav: { side: 'bottom' } },
      }),
    );
    const app = await bootApp({
      surfaces: [demoEntry],
      machines: ['d1'],
      path: '/d/d1/settings/demo/form',
      viewport: 'phone',
      storage,
    });
    view = app.view;
    expect(q('[data-unsaved-hint]')).not.toBeNull();
    await click(q('nav a[href="/d/d1/projects"]'));
    expect(dialog()?.textContent).toContain('Leave without saving?');
    expect(window.location.pathname).toBe('/d/d1/settings/demo/form');
  });
});
