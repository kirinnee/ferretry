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
 * THE PHONE'S MENU IS NEVER EMPTY under Find (a Fold unfolded drew Find, the close button and the dock, and nothing between
 * them, "as usual" three times over). Whatever a layout says about the side column, the overlay drawer draws the ferret list, or one
 * sentence that says why it does not.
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
): Promise<{ words: string; held: string | null }> => {
  const app = await bootApp({ surfaces, machines: ['d1'], path, storage, viewport: 'phone' });
  view = app.view;
  await interact(() =>
    must(app.view.container.querySelector<HTMLElement>('button[aria-label="Menu"]'), 'the menu button').click(),
  );
  const slot = app.view.container.querySelector('.fy-drawer--overlay .fy-drawer__list');
  return { words: slot?.textContent ?? '', held: slot?.getAttribute('data-holds') ?? null };
};

describe('the phone menu always holds the ferret list or a sentence', () => {
  const cases: readonly [string, Record<string, unknown>, Record<string, unknown>?][] = [
    ['a right-hand column that holds another screen', { show: 'wide-only', holds: 'inbox', at: 'right' }],
    ['a column on the right that names no edge', { show: 'always', holds: 'inbox' }],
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

  test('the layout says Never: one sentence says why, where to turn it back on, and no list is drawn', async () => {
    const { words, held } = await menuList(saved({ show: 'never', holds: 'ferrets.ferrets', at: 'left' }));
    expect(words).toContain('holds the places only, with no ferret list');
    expect(words).toContain('Settings › Layout');
    expect(held).toBeNull();
  });

  test('this computer has no ferret list: one sentence says so', async () => {
    const { words } = await menuList(saved({ show: 'always', holds: 'inbox', at: 'right' }), [inbox]);
    expect(words).toContain('has no ferret list turned on');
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
