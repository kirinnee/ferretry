import { describe, expect, test } from 'bun:test';
import type { Manifest } from '@ferretry/kernel/manifest';
import { LayoutSchema } from '@ferretry/plugin-layouts/contract';
import { isPlaceOf, planFrame, type ScreenRef, viewsOf } from '../../../src/layout/engine.ts';
import { resolveLayout } from '../../../src/layout/layout.ts';
import { useNavCatalog } from '../../../src/layout/nav-catalog.ts';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { mount } from '../../support/dom.ts';

/** A place that stands in for another plugin's (`nav.insteadOf`): it is there only on a machine where that plugin is off. */
const plugin = (id: string, ui: NonNullable<Manifest['ui']>): SurfaceEntry => ({
  id,
  title: id,
  core: false,
  contract: 'h',
  consumes: [],
  manifest: { id, title: id, version: '5.0.0', api: 5, core: false, kinds: ['view'], ui } as Manifest,
});

const inbox = plugin('inbox', { screens: [{ id: 'inbox', path: 'inbox', nav: { label: 'Inbox', order: 10 } }] });
const notes = plugin('notes', {
  screens: [{ id: 'notes', path: 'notes', nav: { label: 'Notes', order: 10, insteadOf: 'inbox.inbox' } }],
});
const both = viewsOf([inbox, notes]);
const screen = both.screens.get('notes.notes') as ScreenRef;
const on =
  (...plugins: readonly string[]) =>
  (daemon: string | undefined, plugin: string): boolean =>
    daemon === undefined || plugins.includes(plugin);

describe('a place that stands in for another', () => {
  test('is a place only where its own plugin is on and the other one is off', () => {
    expect(isPlaceOf(screen, 'd', on('notes'))).toBe(true);
    expect(isPlaceOf(screen, 'd', on('notes', 'inbox'))).toBe(false);
    expect(isPlaceOf(screen, 'd', on('inbox'))).toBe(false);
    expect(isPlaceOf(screen, undefined, on())).toBe(false);
  });

  test('changes nothing for a place that stands for itself', () => {
    const own = both.screens.get('inbox.inbox') as ScreenRef;
    expect(isPlaceOf(own, 'd', on('inbox', 'notes'))).toBe(true);
    expect(isPlaceOf(own, 'd', on('notes'))).toBe(false);
    expect(isPlaceOf({ ...own, path: '/inbox' }, 'd', on())).toBe(true);
  });

  test('stays in the plan of every paired machine, for the one that needs it', () => {
    const layout = LayoutSchema.parse({ id: 'mine', nav: { side: 'left', style: 'rail', items: [], hidden: [] } });
    const entries = planFrame(resolveLayout(layout, 'wide'), both).nav.entries;
    expect(entries.map(entry => (entry.kind === 'shell' ? entry.item : entry.screen.id))).toEqual([
      'inbox',
      'notes',
      'settings',
    ]);
  });

  test('stands where the other one stands in a list that names only that one, and nowhere without it', () => {
    const lamp = plugin('lamp', { screens: [{ id: 'lamp', path: 'lamp', nav: { label: 'Lamp', order: 5 } }] });
    const listed = (items: readonly string[], surfaces: readonly SurfaceEntry[] = [inbox, notes, lamp]) => {
      const layout = LayoutSchema.parse({ id: 'mine', nav: { side: 'left', style: 'rail', items } });
      const { entries } = planFrame(resolveLayout(layout, 'wide'), viewsOf(surfaces)).nav;
      return entries.map(entry => (entry.kind === 'shell' ? entry.item : entry.screen.id));
    };
    expect(listed(['lamp', 'inbox', 'settings'])).toEqual(['lamp', 'inbox', 'notes', 'settings']);
    expect(listed(['inbox', 'lamp', 'settings'])).toEqual(['inbox', 'notes', 'lamp', 'settings']);
    expect(listed(['lamp', 'settings'])).toEqual(['lamp', 'settings']);
    // Every paired machine has the other one off: its place is not installed at all, only its name is in the list, in either spelling.
    expect(listed(['lamp', 'inbox', 'settings'], [notes, lamp])).toEqual(['lamp', 'notes', 'settings']);
    expect(listed(['inbox.inbox', 'lamp'], [notes, lamp])).toEqual(['notes', 'lamp', 'settings']);
  });

  test('is a row of the Layout tab only when no paired machine has the other plugin on', async () => {
    const rows = async (surfaces: readonly SurfaceEntry[]) => {
      const Probe = () => (
        <p>
          {useNavCatalog()
            .map(item => item.id)
            .join(' ')}
        </p>
      );
      const mounted = await mount(
        <ShellContext.Provider value={{ views: viewsOf(surfaces) } as unknown as ShellModel}>
          <Probe />
        </ShellContext.Provider>,
      );
      const said = mounted.container.textContent;
      await mounted.unmount();
      return said;
    };
    expect(await rows([inbox, notes])).toBe('inbox.inbox settings');
    expect(await rows([notes])).toBe('notes.notes settings');
  });
});
