import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { provideToShell } from '../../../src/connect/provides.ts';
import { RendererView } from '../../../src/shell/renderer-view.tsx';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import type { LayoutOverrides } from '../../../src/layout/layout.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { hidesUi, withoutUi } from '../../../src/surfaces/simple-mode-ui.ts';
import { parseInventory } from '../../../src/client/inventory.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { inventoryOf } from '../client/fixtures.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * SIMPLE MODE'S UI RULE (docs/simple-mode.md "What stays on"): a chat-set plugin that says `simpleModeUi: 'hidden'`
 * is offered nowhere on a machine that says it runs in simple mode (no settings tab, no panel, no finder entry), while
 * the plugin itself stays running: its standing, its client and its shell parts are what pairing and the carriers need.
 * Off simple mode, the same app draws all of it again.
 */

const hiddenManifest = manifestOf('tunnels', {
  chatSet: true,
  simpleModeUi: 'hidden',
  ui: {
    settings: [{ id: 'tunnel-tab', label: 'Tunnel tab', order: 10, group: 'behaviour' }],
    renderers: [{ key: 'reference:%t', kind: 'reference', prefix: '%t' }],
    panels: [
      { id: 'tunnel-note', slot: 'nav', order: 10 },
      { id: 'tunnel-device', slot: 'device.settings', order: 10 },
    ],
  },
});
const hidden = entryOf(
  hiddenManifest,
  provideToShell(
    implementApp(hiddenManifest, {
      build: () => ({
        settings: { 'tunnel-tab': () => <p>tab body</p> },
        renderers: {
          'reference:%t': ({ value }: { readonly value: unknown }) => <b data-testid="drawn">{String(value)}</b>,
        },
      }),
    }),
    {
      commands: () => () => [
        {
          id: 'tunnel-limits-cmd',
          group: 'Tunnels',
          label: 'Tunnel limits',
          description: 'Open the limits',
          keywords: ['tunnel'],
          run: () => {},
        },
      ],
      navPanels: { 'tunnel-note': (): ReactNode => <p data-testid="tunnel-note">Tunnel note</p> },
      deviceSettings: { 'tunnel-device': (): ReactNode => <p data-testid="tunnel-device">Tunnel device</p> },
    },
  ),
);

const keepManifest = manifestOf('keep', {
  chatSet: true,
  ui: {
    settings: [{ id: 'keep-tab', label: 'Keep tab', order: 11, group: 'behaviour' }],
  },
});
// A neighbour that draws the other plugin's renderer, as the chat draws a `%terminal` reference.
const keep = entryOf(
  keepManifest,
  provideToShell(
    implementApp(keepManifest, {
      build: () => ({
        settings: {
          'keep-tab': () => (
            <RendererView daemon="d1" rendererKey="reference:%t" value="x" fallback={<i data-testid="plain">x</i>} />
          ),
        },
      }),
    }),
    {},
  ),
);

const layout = () => {
  const storage = memoryStore();
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      nav: { side: 'left', style: 'list', items: ['settings'] },
      side: { holds: 'panels', show: 'always', at: 'right' },
      panels: { 'ferret.side': [] },
      'composer.tools': [],
    } as LayoutOverrides),
  );
  return storage;
};

const text = (): string => document.body.textContent ?? '';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const boot = async (path: string, simple: readonly string[], machines: readonly string[] = ['d1']) => {
  const app = await bootApp({ surfaces: [hidden, keep], machines, path, storage: layout(), simple });
  view = app.view;
  await settle();
  return app;
};

const openBar = async (query: string): Promise<string> => {
  await interact(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  });
  await settle();
  const input = document.body.querySelector<HTMLInputElement>('input[role="combobox"]');
  if (input === null) throw new Error('no query box');
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  return document.querySelector('[role="dialog"]')?.textContent ?? '';
};

describe('a plugin that hides its UI in simple mode', () => {
  test('simple mode: no settings tab and no nav panel, the other chat-set tab stays', async () => {
    await boot('/d/d1/settings', ['d1']);
    expect(text()).not.toContain('Tunnel tab');
    expect(text()).toContain('Keep tab');
  });

  test('simple mode off: the settings tab is back', async () => {
    await boot('/d/d1/settings', []);
    expect(text()).toContain('Tunnel tab');
    expect(text()).toContain('Keep tab');
  });

  test('simple mode: no device settings panel; off: it is drawn', async () => {
    await boot('/settings', ['d1']);
    expect(document.querySelector('[data-testid="tunnel-device"]')).toBeNull();
    await view?.unmount();
    view = null;
    await boot('/settings', []);
    expect(document.querySelector('[data-testid="tunnel-device"]')).not.toBeNull();
  });

  test('simple mode: the finder offers no tab of it; off: it does', async () => {
    await boot('/d/d1', ['d1']);
    expect(await openBar('tunnel')).not.toContain('Tunnel tab');
    await view?.unmount();
    view = null;
    await boot('/d/d1', []);
    expect(await openBar('tunnel')).toContain('Tunnel tab');
  });

  test('its renderer is not offered in simple mode: the reference stays plain; off, the owner draws it', async () => {
    await boot('/d/d1/settings/keep', ['d1']);
    expect(document.querySelector('[data-testid="plain"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="drawn"]')).toBeNull();
    await view?.unmount();
    view = null;
    await boot('/d/d1/settings/keep', []);
    expect(document.querySelector('[data-testid="drawn"]')).not.toBeNull();
  });

  test('simple mode: the finder offers none of its commands either; off, it does', async () => {
    await boot('/d/d1', ['d1']);
    expect(await openBar('tunnel')).not.toContain('Tunnel limits');
    await view?.unmount();
    view = null;
    await boot('/d/d1', []);
    expect(await openBar('tunnel')).toContain('Tunnel limits');
  });

  test('a deep link to its tab in simple mode says there is no such tab, and draws none of it', async () => {
    await boot('/d/d1/settings/tunnels', ['d1']);
    expect(text()).not.toContain('tab body');
  });

  test('simple mode off, the deep link draws it', async () => {
    await boot('/d/d1/settings/tunnels', []);
    expect(text()).toContain('tab body');
  });

  test('the plugin itself stays allowed in simple mode: its client is what pairing and the carriers use', async () => {
    const app = await boot('/d/d1', ['d1']);
    expect(app.runtime.standing('d1', 'tunnels')).toEqual({ state: 'allowed' });
    expect(app.runtime.uiHidden('d1', 'tunnels')).toBe(true);
    expect(app.runtime.uiHidden('d1', 'keep')).toBe(false);
    expect(app.runtime.listedSurfaces('d1').some(entry => entry.id === 'tunnels')).toBe(true);
  });

  test('it follows the inventory live: simple mode read, the UI goes; not read, it returns', async () => {
    const app = await boot('/d/d1/settings', []);
    expect(text()).toContain('Tunnel tab');
    app.machine('d1').simple = true;
    await app.reread('d1');
    expect(text()).not.toContain('Tunnel tab');
    app.machine('d1').simple = false;
    await app.reread('d1');
    expect(text()).toContain('Tunnel tab');
  });

  test('with two machines it hides only where EVERY machine runs in simple mode', async () => {
    const app = await boot('/d/d1/settings', ['d1'], ['d1', 'd2']);
    expect(app.runtime.uiHidden('d1', 'tunnels')).toBe(true);
    expect(app.runtime.uiHidden('d2', 'tunnels')).toBe(false);
    expect(app.runtime.listedSurfaces('d1').find(entry => entry.id === 'tunnels')?.manifest.ui).toBeUndefined();
    expect(app.runtime.listedSurfaces('d2').find(entry => entry.id === 'tunnels')?.manifest.ui).toBeDefined();
    expect(app.runtime.listedSurfaces().find(entry => entry.id === 'tunnels')?.manifest.ui).toBeDefined();
  });
});

describe('the rule itself', () => {
  const inventory = (simple: boolean) =>
    parseInventory({ ...(inventoryOf([hidden, keep]) as object), ...(simple ? { simpleMode: true } : {}) });

  test('hidesUi needs the machine in simple mode AND the plugin asking', () => {
    expect(hidesUi(hidden, inventory(true))).toBe(true);
    expect(hidesUi(hidden, inventory(false))).toBe(false);
    expect(hidesUi(keep, inventory(true))).toBe(false);
    expect(hidesUi(hidden, undefined)).toBe(false);
    expect(hidesUi(hidden, { kind: 'unreadable' })).toBe(false);
  });

  test('withoutUi drops only the ui, and gives the same object every time', () => {
    const stripped = withoutUi(hidden);
    expect(stripped.manifest.ui).toBeUndefined();
    expect(stripped.manifest.id).toBe('tunnels');
    expect(stripped.app).toBe(hidden.app);
    expect(withoutUi(hidden)).toBe(stripped);
  });
});

describe('over the real plugin registry', () => {
  // What a simple-mode machine runs: the core and the chat set, as compiled.
  const kept = generated.surfaces.filter(entry => entry.core || entry.manifest.chatSet === true);
  const real = (id: string) => {
    const entry = generated.surfaces.find(candidate => candidate.id === id);
    if (entry === undefined) throw new Error(`no surface ${id}`);
    return entry;
  };

  test('the three chat-set members that ask are Terminals, Connections and Sign in with ChatGPT, and no other', () => {
    expect(
      generated.surfaces
        .filter(entry => entry.manifest.simpleModeUi === 'hidden')
        .map(entry => entry.id)
        .sort(),
    ).toEqual(['chatgpt-signin', 'connections', 'terminals']);
    for (const entry of generated.surfaces.filter(candidate => candidate.manifest.simpleModeUi === 'hidden'))
      expect(entry.manifest.chatSet).toBe(true);
  });

  test('simple mode: no Terminals tab, panel or renderer and no Connection tab or panel; every other chat-set screen stays', async () => {
    const app = await bootApp({ surfaces: kept, machines: ['d1'], path: '/d/d1', simple: ['d1'] });
    view = app.view;
    await settle();
    const listed = (id: string) => app.runtime.listedSurfaces('d1').find(entry => entry.id === id);
    for (const id of ['terminals', 'connections', 'chatgpt-signin']) {
      expect(listed(id)).toBeDefined();
      expect(listed(id)?.manifest.ui).toBeUndefined();
      expect(listed(id)?.app).toBe(real(id).app);
      expect(app.runtime.standing('d1', id)).toEqual({ state: 'allowed' });
    }
    // the chat itself, the harnesses and the places a person signs in or pairs from keep their UI
    for (const id of ['conversation', 'access', 'logins', 'runtimes', 'accounts']) {
      expect(listed(id)?.manifest.ui).toEqual(real(id).manifest.ui);
    }
  });

  test('simple mode off: Terminals and Connections draw all they did', async () => {
    const app = await bootApp({ surfaces: kept, machines: ['d1'], path: '/d/d1' });
    view = app.view;
    await settle();
    for (const id of ['terminals', 'connections'])
      expect(app.runtime.listedSurfaces('d1').find(entry => entry.id === id)?.manifest.ui).toEqual(
        real(id).manifest.ui,
      );
    expect(real('terminals').manifest.ui?.settings?.map(tab => tab.id)).toEqual(['terminals', 'limits']);
    expect(real('connections').manifest.ui?.settings?.map(tab => tab.id)).toEqual(['connection']);
  });
});
