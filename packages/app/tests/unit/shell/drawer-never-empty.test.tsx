import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import type { LayoutOverrides } from '../../../src/layout/layout.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { interact, type Mounted, must } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf } from './frame-fixtures.tsx';

/**
 * THE DRAWER IS NEVER EMPTY under Find (an unfolded foldable drew Find, the close button and the dock, and nothing between
 * them). Whatever a layout says about the side column, at a phone's width and at a wide one, the drawer draws the ferret list, or
 * one sentence that says why it does not.
 */

const inboxManifest = manifestOf('inbox', {
  ui: { screens: [{ id: 'inbox', path: 'inbox', nav: { label: 'Inbox', order: 1 } }] },
});
const inbox = entryOf(
  inboxManifest,
  provideToShell(implementApp(inboxManifest, { build: () => ({ screens: { inbox: () => <p>inbox page</p> } }) }), {}),
);
const ferretsManifest = manifestOf('ferrets', {
  ui: { screens: [{ id: 'ferrets', path: 'ferrets', nav: { label: 'Ferrets', order: 5 } }] },
});
const ferrets = entryOf(
  ferretsManifest,
  provideToShell(
    implementApp(ferretsManifest, { build: () => ({ screens: { ferrets: () => <p>ferret rows</p> } }) }),
    {},
  ),
);

const NAV = { side: 'left', style: 'list', items: ['inbox'] };
const PHONE_NAV = { side: 'left', items: ['inbox'] };

const saved = (side: Record<string, unknown>, phoneSide?: Record<string, unknown>) => {
  const storage = memoryStore();
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      nav: NAV,
      side,
      phone: { nav: PHONE_NAV, ...(phoneSide === undefined ? {} : { side: phoneSide }) },
      panels: { 'ferret.side': [] },
      'composer.tools': [],
    } as LayoutOverrides),
  );
  return storage;
};

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

/** The phone's menu, opened with its button: the words in the list slot under Find. */
const menuList = async (
  storage: ReturnType<typeof memoryStore>,
  surfaces = [inbox, ferrets],
  path = '/d/d1/inbox',
  viewport: 'phone' | 'wide' = 'phone',
): Promise<{ words: string; held: string | null }> => {
  const app = await bootApp({ surfaces, machines: ['d1'], path, storage, viewport });
  view = app.view;
  if (viewport === 'phone')
    await interact(() =>
      must(app.view.container.querySelector<HTMLElement>('button[aria-label="Menu"]'), 'the menu button').click(),
    );
  const slot = app.view.container.querySelector('.fy-drawer__list');
  return { words: slot?.textContent ?? '', held: slot?.getAttribute('data-holds') ?? null };
};

describe('the phone menu always holds the ferret list or a sentence', () => {
  const cases: readonly [string, Record<string, unknown>, Record<string, unknown>?][] = [
    ['a right-hand column that holds another screen', { show: 'wide-only', holds: 'inbox', at: 'right' }],
    ['a column that holds nothing', { show: 'always', holds: 'none' }],
    ['a column of panels with no panel in the slot', { show: 'always', holds: 'panels', at: 'left' }],
    ['a column on a screen name that does not resolve', { show: 'always', holds: 'gone.screen', at: 'left' }],
    [
      'a phone override that moves the column to the right',
      { show: 'always', holds: 'ferrets.ferrets', at: 'left' },
      { at: 'right', holds: 'inbox' },
    ],
    [
      'a phone override that holds nothing',
      { show: 'always', holds: 'ferrets.ferrets', at: 'left' },
      { holds: 'none' },
    ],
  ];
  for (const [name, side, phoneSide] of cases)
    test(`${name}: the ferret list is drawn`, async () => {
      const { words, held } = await menuList(saved(side, phoneSide));
      expect(words).toContain('ferret rows');
      expect(held).toBe('ferret-list');
    });

  test('the layout says Never: the list is drawn all the same (Never is the column beside the page, not the menu)', async () => {
    for (const viewport of ['phone', 'wide'] as const) {
      const { words, held } = await menuList(
        saved({ show: 'never', holds: 'ferrets.ferrets', at: 'left' }),
        [inbox, ferrets],
        '/d/d1/inbox',
        viewport,
      );
      expect(words, viewport).toContain('ferret rows');
      expect(held, viewport).toBe('ferret-list');
      await view?.unmount();
      view = null;
    }
  });

  test('the wide drawer holds the list too, whatever the layout holds in the column beside the page', async () => {
    for (const [name, side] of [
      ['another screen on the right', { show: 'wide-only', holds: 'inbox', at: 'right' }],
      ['nothing', { show: 'always', holds: 'none' }],
      ['panels with none in the slot', { show: 'always', holds: 'panels', at: 'left' }],
    ] as const) {
      const { words, held } = await menuList(saved(side), [inbox, ferrets], '/d/d1/lanes', 'wide');
      expect(words, name).toContain('ferret rows');
      expect(held, name).toBe('ferret-list');
      await view?.unmount();
      view = null;
    }
  });

  test('this computer has no ferret list: one sentence says so, at both widths', async () => {
    for (const viewport of ['phone', 'wide'] as const) {
      const { words } = await menuList(
        saved({ show: 'always', holds: 'inbox', at: 'right' }),
        [inbox],
        '/d/d1/inbox',
        viewport,
      );
      expect(words, viewport).toContain('has no ferret list turned on');
      await view?.unmount();
      view = null;
    }
  });

  test('the layout that holds the ferret list on the left still draws it (nothing changes for a good layout)', async () => {
    const { words, held } = await menuList(saved({ show: 'always', holds: 'ferrets.ferrets', at: 'left' }));
    expect(words).toContain('ferret rows');
    expect(held).toBe('ferret-list');
  });

  test('the Ferrets page itself: the menu draws the list over it', async () => {
    const { words } = await menuList(
      saved({ show: 'wide-only', holds: 'inbox', at: 'right' }),
      [inbox, ferrets],
      '/d/d1/ferrets',
    );
    expect(words).toContain('ferret rows');
  });
});
