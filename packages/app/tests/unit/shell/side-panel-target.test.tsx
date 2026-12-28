import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { useState } from 'react';
import { provideToShell } from '../../../src/connect/provides.ts';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
import { requestSidePanel } from '../../../src/shell/side-panel-request.ts';
import { sidePaneOpen } from '../../../src/shell/side-pane-open.ts';
import { useWorkspaceInstanceList } from '../../../src/shell/workspace-instances-context.tsx';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * A SIDE PANEL REQUEST MAY NAME ONE THING (a pull request, a task): the workspace shows that thing's own tab and adds none for the panel
 * that owns it. The panel reads what is open from its own store, which the asker fills before it asks.
 */

/** What is open, as the stand-in panel's own store holds it. */
let things: readonly string[] = [];

function Things() {
  const [active, setActive] = useState<string>();
  useWorkspaceInstanceList(
    'thingpage.things',
    things.map(id => ({ id, label: `Thing ${id}` })),
    { select: setActive, close: () => {} },
  );
  return <p data-testid="things">{active ?? 'all'}</p>;
}

const manifest = manifestOf('thingpage', {
  ui: {
    screens: [{ id: 'page', path: 'page', nav: { label: 'Page', order: 1 } }],
    panels: [{ id: 'things', slot: 'ferret.side', order: 10 }],
  },
});
const plugin = entryOf(
  manifest,
  provideToShell(
    implementApp(manifest, {
      build: () => ({
        screens: { page: () => <FerretWorkspace chat={<p>chat</p>} daemon="d1" subject="zoe" /> },
        panels: { things: Things },
      }),
    }),
    {},
  ),
);

let view: Mounted | null = null;
const setViewport = (width: number, height: number): void =>
  (window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }).happyDOM.setViewport(
    { width, height },
  );

const boot = async (width: number): Promise<HTMLElement> => {
  setViewport(width, 800);
  const storage = memoryStore();
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      nav: { style: 'list', items: ['page'] },
      side: { holds: 'panels' },
      phone: { nav: { side: 'bottom', items: ['page'] } },
      panels: { 'ferret.side': ['things'] },
      'composer.tools': [],
    }),
  );
  const app = await bootApp({ surfaces: [plugin], machines: ['d1'], path: '/d/d1/page', storage });
  view = app.view;
  return app.view.container;
};
const ask = async (target?: string): Promise<void> => {
  if (target !== undefined && !things.includes(target)) things = [...things, target];
  await interact(() =>
    requestSidePanel({ daemon: 'd1', ferret: 'zoe', panelId: 'things', ...(target === undefined ? {} : { target }) }),
  );
  await settle();
};
const chips = (page: HTMLElement): string[] =>
  [...page.querySelectorAll('[data-phone-chip]')].map(chip => chip.getAttribute('data-phone-chip') ?? '');
const chosen = (page: HTMLElement): string | null | undefined =>
  page.querySelector('[data-phone-chip][aria-selected="true"]')?.getAttribute('data-phone-chip');

afterEach(async () => {
  await view?.unmount();
  view = null;
  things = [];
  sidePaneOpen.set(false);
  setViewport(1024, 768);
});

for (const [name, width] of [
  ['beside the chat', 1280],
  ['on the phone', 390],
] as const)
  describe(`a request that names one thing, ${name}`, () => {
    test('shows that thing in a tab of its own, and adds no tab for the panel', async () => {
      const page = await boot(width);
      await ask('a');
      expect(chips(page)).toEqual(['chat', 'thingpage.things:a']);
      expect(chosen(page)).toBe('thingpage.things:a');
      expect(page.querySelector('[data-testid="things"]')?.textContent).toBe('a');
    });

    test('asked again after another tab was chosen, its tab comes back on show', async () => {
      const page = await boot(width);
      await ask('a');
      await interact(() => page.querySelector<HTMLButtonElement>('[data-phone-chip="chat"]')?.click());
      await settle();
      expect(chosen(page)).toBe('chat');
      await ask('a');
      expect(chosen(page)).toBe('thingpage.things:a');
    });

    test('without a thing the panel itself is shown, in its own tab, as before', async () => {
      const page = await boot(width);
      await ask();
      expect(chips(page)).toEqual(['chat', 'thingpage.things']);
      expect(chosen(page)).toBe('thingpage.things');
    });
  });
