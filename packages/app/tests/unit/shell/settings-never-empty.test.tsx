import { describe, expect, test } from 'bun:test';
import { generated } from '../../../src/generated/surfaces.ts';
import { scopeOf } from '../../../src/shell/settings-tab.ts';
import { settingsOfflineWords } from '../../../src/shell/settings-offline-line.tsx';
import { bootApp, settle } from './frame-fixtures.tsx';

/**
 * NO SETTINGS PAGE IS EVER ITS HEADING ALONE (the owner's picture: Settings › Audio › Voice mode, with the computer away, was a title
 * and nothing under it: no word why, no way out). The class, not the one page: EVERY settings tab of EVERY compiled plugin, in the two
 * ways a machine fails a read: it never answers, and it answers with an error. A tab added tomorrow is walked by itself, because the
 * list is the generated registry.
 *
 * "A word" is text the page draws besides its own heading and the shell's one offline line: that line is drawn above EVERY tab, so it
 * would make every page pass, and the page's own part must say something of its own (a loader's words, a sentence, a row).
 */

const TABS = generated.surfaces.flatMap(entry =>
  (entry.manifest.ui?.settings ?? []).map(tab => ({ plugin: entry.id, id: tab.id, label: tab.label, scope: scopeOf(tab) })),
);

const MACHINE = 'ws';
const pathOf = (tab: { readonly plugin: string; readonly id: string }): string =>
  `/d/${MACHINE}/settings/${tab.plugin}/${tab.id}`;

/** What the page of the open tab draws besides its heading and the shell's offline line. */
const ownWords = (container: HTMLElement): string => {
  const page = container.querySelector('.fy-settings-page');
  if (page === null) return '';
  const copy = page.cloneNode(true) as HTMLElement;
  for (const part of copy.querySelectorAll('.fy-settings-title, [data-settings-offline]')) part.remove();
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
};

describe('every settings tab says something while its machine fails to answer', () => {
  test('the walk covers the registry', () => {
    expect(TABS.length).toBeGreaterThan(20);
  });

  for (const reads of ['never', 'error'] as const)
    test(`${reads === 'never' ? 'a machine that never answers' : 'a machine that answers with an error'}: no tab is its heading alone`, async () => {
      const empty: string[] = [];
      for (const tab of TABS) {
        const app = await bootApp({ surfaces: generated.surfaces, machines: [MACHINE], path: pathOf(tab), reads });
        try {
          await settle();
          if (ownWords(app.view.container) === '') empty.push(`${tab.plugin}/${tab.id} (${tab.label})`);
        } finally {
          await app.view.unmount();
        }
      }
      expect(empty).toEqual([]);
    }, 240_000);

  test('the shell says why above every machine tab, and not above a page that is this device only', async () => {
    const machineTab = TABS.find(tab => tab.scope === 'machine');
    if (machineTab === undefined) throw new Error('no machine tab in the registry');
    const app = await bootApp({ surfaces: generated.surfaces, machines: [MACHINE], path: pathOf(machineTab), reads: 'never' });
    try {
      await settle();
      const line = app.view.container.querySelector('[data-settings-offline]');
      expect(line?.textContent).toContain(settingsOfflineWords('ws-host'));
      expect(line?.querySelector('[data-settings-look-again]')?.textContent).toBe('Look again now');
    } finally {
      await app.view.unmount();
    }
    const deviceTab = TABS.find(tab => tab.scope === 'device');
    if (deviceTab === undefined) return;
    const other = await bootApp({ surfaces: generated.surfaces, machines: [MACHINE], path: pathOf(deviceTab), reads: 'never' });
    try {
      await settle();
      expect(other.view.container.querySelector('[data-settings-offline]')).toBeNull();
    } finally {
      await other.view.unmount();
    }
  }, 60_000);
});
