import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { BUILT_IN_LAYOUTS } from '@ferretry/plugin-layouts/contract';
import { provideToShell } from '../../../src/connect/provides.ts';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
import { useFerretWorkspace } from '../../../src/shell/ferret-workspace-actions.tsx';
import { sidePaneOpen } from '../../../src/shell/side-pane-open.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf } from './frame-fixtures.tsx';

/**
 * THE STRIP TAKES A PRESS ONLY WHERE THE WORKSPACE HAS THE PROJECT PANEL. The question the strip asks is
 * `useFerretWorkspace().shows('project-side')`; here it is asked under the REAL built-in layouts' own side lists: the default
 * (which lists project-side) and the compact one (which does not), on a wide page and on a phone.
 */
function Chat() {
  const workspace = useFerretWorkspace();
  return <p data-testid="shows">{String(workspace?.shows('project-side'))}</p>;
}

const manifest = manifestOf('ferretpage', {
  ui: {
    screens: [{ id: 'page', path: 'page', nav: { label: 'Page', order: 1 } }],
    panels: [{ id: 'project-side', slot: 'ferret.side', order: 21 }],
  },
});
const plugin = entryOf(
  manifest,
  provideToShell(
    implementApp(manifest, {
      build: () => ({
        screens: { page: () => <FerretWorkspace chat={<Chat />} daemon="d1" subject="zoe" /> },
        panels: { 'project-side': () => <p>side</p> },
      }),
    }),
    {},
  ),
);

const layoutOf = (id: 'default' | 'compact') => {
  const storage = memoryStore();
  // The REAL built-in list says whether the layout holds the panel; only the panels this scene provides are handed on (the shell refuses one it cannot draw).
  const list = (BUILT_IN_LAYOUTS.find(layout => layout.id === id)?.panels['ferret.side'] ?? []).filter(
    panel => panel === 'project-side',
  );
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      nav: { style: 'list', items: ['page'] },
      side: { holds: 'panels' },
      phone: { nav: { side: 'bottom', items: ['page'] } },
      panels: { 'ferret.side': list },
      'composer.tools': [],
    }),
  );
  return storage;
};
const setViewport = (width: number, height: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport(
    {
      width,
      height,
    },
  );
const wide = { width: window.innerWidth, height: window.innerHeight };
let view: Mounted | null = null;
afterEach(async () => {
  setViewport(wide.width, wide.height);
  await view?.unmount();
  view = null;
  sidePaneOpen.set(false);
});
const shows = async (id: 'default' | 'compact', phone: boolean): Promise<string | null | undefined> => {
  if (phone) setViewport(390, 844);
  const app = await bootApp({
    surfaces: [plugin],
    machines: ['d1'],
    path: '/d/d1/page',
    storage: layoutOf(id),
    ...(phone ? { viewport: 'phone' as const } : {}),
  });
  view = app.view;
  await new Promise(resolve => setTimeout(resolve, 50));
  return app.view.container.querySelector('[data-testid="shows"]')?.textContent;
};

describe('does this workspace hold the Project panel?', () => {
  for (const phone of [false, true])
    for (const [id, expected] of [
      ['default', 'true'],
      ['compact', 'false'],
    ] as const)
      test(`${phone ? 'phone' : 'wide'}, the ${id} layout: shows is ${expected}`, async () => {
        expect(await shows(id, phone)).toBe(expected);
      }, 20_000);
});
