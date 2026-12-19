import { expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import type { NavShortcut } from '../../../src/connect/provides.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { interact } from '../../support/dom.ts';
import { settleUntil } from '../../../src/testing/settle.ts';
import { bootApp, entryOf, manifestOf } from './frame-fixtures.tsx';

test('the bottom bar reads a plugin source on every paired machine and removes shortcuts when unpinned', async () => {
  const manifest = manifestOf('demo', { ui: { screens: [{ id: 'projects', path: 'projects/:project' }] } });
  let pinned = true;
  const listeners = new Set<() => void>();
  const entry = entryOf(
    manifest,
    provideToShell(implementApp(manifest, { build: () => ({ screens: { projects: () => <p>project</p> } }) }), {
      navShortcuts: ({ daemon }) => {
        const links: readonly NavShortcut[] = [
          { key: `${daemon}/p`, icon: 'folder', label: `Pinned ${daemon}`, to: `/d/${daemon}/projects/p` },
        ];
        const empty: readonly NavShortcut[] = [];
        return {
          snapshot: () => (pinned ? links : empty),
          subscribe: (changed: () => void) => {
            listeners.add(changed);
            return () => listeners.delete(changed);
          },
        };
      },
    }),
  );
  const storage = memoryStore();
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      nav: { items: ['daemons', 'settings'] },
      'composer.tools': [],
      panels: { 'ferret.side': [] },
      side: { holds: 'none' },
      phone: { nav: { side: 'bottom' } },
    }),
  );
  const app = await bootApp({
    surfaces: [entry],
    machines: ['d1', 'd2', 'locked'],
    locked: ['locked'],
    path: '/',
    viewport: 'phone',
    storage,
  });
  const links = () => [...app.view.container.querySelectorAll('.fy-nav--bottom .fy-nav__shortcut')];
  await settleUntil(() => links().length === 2, 'both machines’ shortcuts', interact);
  expect(
    links()
      .map(link => link.getAttribute('href'))
      .sort(),
  ).toEqual(['/d/d1/projects/p', '/d/d2/projects/p']);
  for (const link of links()) {
    expect(link.querySelector('.fy-nav__icon')?.getAttribute('aria-hidden')).toBe('true');
    expect(link.querySelector('.fy-nav__label')?.textContent).toBe(link.getAttribute('title') ?? '');
  }
  await interact(() => {
    pinned = false;
    for (const listener of listeners) listener();
  });
  expect(links()).toHaveLength(0);
  await interact(() => {
    pinned = true;
    for (const listener of listeners) listener();
  });
  app.machine('d1').off.add('demo');
  await app.reread('d1');
  expect(links().map(link => link.getAttribute('href'))).toEqual(['/d/d2/projects/p']);
  await app.view.unmount();
});

test('a shortcut factory that throws contributes no links', async () => {
  const manifest = manifestOf('broken');
  const entry = entryOf(
    manifest,
    provideToShell(implementApp(manifest, { build: () => ({}) }), {
      navShortcuts: () => {
        throw new Error('source unavailable');
      },
    }),
  );
  const app = await bootApp({ surfaces: [entry], machines: ['d1'], path: '/' });
  expect(app.runtime.navShortcuts()).toEqual([]);
  await app.view.unmount();
});
