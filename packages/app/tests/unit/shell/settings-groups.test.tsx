import { afterEach, describe, expect, test } from 'bun:test';
import { SETTINGS_GROUPS, settingsGroupOf } from '@ferretry/kernel/manifest';
import { generated } from '../../../src/generated/surfaces.ts';
import { groupSettingsTabs } from '../../../src/shell/settings-tab.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * SETTINGS IS GROUPED, AND THIS DEVICE IS ONE CLICK AWAY (s6 R2-5, R2-7). v4 listed a machine's panels under titled
 * groups (`machine-panels.ts`: Supervision, More agent settings, Sites and secrets, Devices & access, Health, Tools,
 * Advanced, About) and reached "This device" from Settings; 5.0 drew one row of every tab and only Ctrl+K reached the
 * device page. A plugin names its tab's group in its manifest, so the shell never names a plugin.
 */

const tab = (plugin: string, id: string, group?: string, order = 0) => ({
  plugin,
  id,
  label: id,
  order,
  ...(group === undefined ? {} : { group }),
});

describe('groupSettingsTabs', () => {
  test('lists each group once, in the shell’s order, with its tabs in their own order', () => {
    const groups = groupSettingsTabs([
      tab('a', 'files', 'advanced', 90),
      tab('b', 'logins', 'agents', 25),
      tab('c', 'warden', 'supervision', 60),
      tab('d', 'runtimes', 'agents', 10),
    ] as never);
    expect(groups.map(group => [group.label, group.tabs.map(entry => entry.id)])).toEqual([
      ['Agents and tools', ['runtimes', 'logins', 'warden']],
      ['This machine', ['files']],
    ]);
  });

  test('there are six groups in all, and every older id a tab may still name files under one of them', () => {
    expect(SETTINGS_GROUPS.map(group => group.label)).toEqual([
      'Appearance',
      'Audio',
      'Speed-up keys',
      'This device',
      'Agents and tools',
      'This machine',
    ]);
    for (const old of [
      'general',
      'behaviour',
      'supervision',
      'agent-settings',
      'tools',
      'sites',
      'devices-access',
      'health',
      'advanced',
      'about',
    ]) {
      expect(settingsGroupOf(old), old).toBeDefined();
    }
    expect(settingsGroupOf('nonesuch')).toBeUndefined();
    expect(settingsGroupOf(undefined)).toBeUndefined();
  });

  test('a tab that names no group (or one the shell does not know) is listed last, under More, never dropped', () => {
    const groups = groupSettingsTabs([
      tab('a', 'lonely'),
      tab('b', 'odd', 'nonesuch'),
      tab('c', 'warden', 'supervision'),
    ] as never);
    expect(groups.map(group => [group.label, group.tabs.map(entry => entry.id)])).toEqual([
      ['Agents and tools', ['warden']],
      ['More', ['lonely', 'odd']],
    ]);
  });
});

describe('every settings tab a shipped plugin declares belongs to a group', () => {
  test('names a group the shell knows', () => {
    const loose = generated.surfaces.flatMap(entry =>
      (entry.manifest.ui?.settings ?? [])
        .filter(setting => settingsGroupOf(setting.group) === undefined)
        .map(setting => `${entry.id}/${setting.id}`),
    );
    expect(loose).toEqual([]);
  });
});

const demo = manifestOf('demo', {
  ui: {
    settings: [
      { id: 'one', label: 'Tab one', order: 10, group: 'supervision' },
      { id: 'two', label: 'Tab two', order: 11, group: 'health' },
    ],
  },
});
const demoEntry = entryOf(demo, {
  screens: {},
  settings: { one: () => <p>one</p>, two: () => <p>two</p> },
} as never);

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

describe('the daemon Settings page', () => {
  test('draws each group under its heading, and no flat row of tabs', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings' });
    view = app.view;
    await settle();
    const nav = view.container.querySelector('#fy-settings-block-machine')?.parentElement as HTMLElement;
    const groups = [...nav.querySelectorAll('.fy-tab-group')].map(group => ({
      heading: group.querySelector('summary')?.textContent,
      links: [...group.querySelectorAll('a')].map(link => link.textContent),
    }));
    expect(groups).toEqual([
      { heading: 'Agents and tools', links: ['Tab one'] },
      { heading: 'This machine', links: ['Tab two'] },
    ]);
  });

  test('this browser’s block lists Look and feel under Appearance and This device under This device, not one lump', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings' });
    view = app.view;
    await settle();
    const block = view.container.querySelector('#fy-settings-block-device')?.parentElement as HTMLElement;
    const groups = [...block.querySelectorAll('.fy-tab-group')].map(group => ({
      heading: group.querySelector('summary')?.textContent,
      links: [...group.querySelectorAll('a')].map(link => [link.textContent, link.getAttribute('href')]),
    }));
    expect(groups).toEqual([
      { heading: 'Appearance', links: [['Look and feel', '/d/d1/settings/appearance']] },
      { heading: 'This device', links: [['This device', '/d/d1/settings/device']] },
    ]);
  });

  test('Look and feel opens INSIDE Settings and holds the look; This device no longer does', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings/appearance' });
    view = app.view;
    await settle();
    expect(view.container.querySelector('.fy-settings-title')?.textContent).toBe('Look and feel');
    expect(view.container.querySelector('.fy-settings-page')?.textContent).toContain('Text size');
    expect(view.container.querySelector('.fy-settings-nav [aria-current="page"]')?.textContent).toBe('Look and feel');
    await view.unmount();

    const device = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings/device' });
    view = device.view;
    await settle();
    expect(view.container.querySelector('.fy-settings-title')?.textContent).toBe('This device');
    const text = view.container.querySelector('.fy-settings-page')?.textContent ?? '';
    expect(text).not.toContain('Text size');
    expect(text).not.toContain('Palette');
    expect(view.container.querySelector('.fy-settings-page [data-layout-in-use]')).not.toBeNull();
  });

  test('reaches This device from Settings, at an address INSIDE the machine’s Settings', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings' });
    view = app.view;
    await settle();
    const link = [...view.container.querySelectorAll('a')].find(a => a.textContent === 'This device');
    expect(link?.getAttribute('href')).toBe('/d/d1/settings/device');
  });

  test('selecting This device keeps the settings route: same list, the section opened in the panel, no page change', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings' });
    view = app.view;
    await settle();
    const link = [...view.container.querySelectorAll('a')].find(a => a.textContent === 'This device') as HTMLElement;
    await interact(async () => link.click());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/settings/device');
    // Still the Settings page: its list is on screen and the panel is titled by the section, not a separate page.
    expect(view.container.querySelector('nav[aria-label="Plugin settings"]')).not.toBeNull();
    expect(view.container.querySelector('.fy-settings-title')?.textContent).toBe('This device');
    expect(view.container.querySelector('.fy-settings-page [data-layout-in-use]')).not.toBeNull();
    expect(link.getAttribute('aria-current')).toBe('page');
    expect(link.className).toContain('fy-tab--active');
  });

  test('This device points back at the daemon’s Settings when one is paired', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/settings' });
    view = app.view;
    await settle();
    const hrefs = [...view.container.querySelectorAll('a')].map(a => a.getAttribute('href'));
    expect(hrefs).toContain('/d/d1/settings');
  });
});

describe('the Settings frame is v4’s: a machine header, the list beside the panel, one group open', () => {
  test('names the machine and says whether it answers, and that these settings are that machine’s', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings' });
    view = app.view;
    await settle();
    const head = view.container.querySelector('.fy-settings-machine') as HTMLElement;
    expect(head.querySelector('.fy-settings-machine__name')?.textContent).toBeTruthy();
    expect(head.querySelector('.fy-settings-machine__state')?.getAttribute('data-online')).toMatch(/^(true|false)$/);
    expect(head.querySelector('.fy-settings-machine__scope')?.textContent).toContain('This machine');
  });

  test('only the group holding the current tab is open, so the list is headings and not a wall of links', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings/demo/two' });
    view = app.view;
    await settle();
    const machineBlock = view.container.querySelector('#fy-settings-block-machine')?.parentElement as HTMLElement;
    const open = [...machineBlock.querySelectorAll('.fy-tab-group')].map(group => [
      group.querySelector('summary')?.textContent,
      (group as HTMLDetailsElement).open,
    ]);
    expect(open).toEqual([
      ['Agents and tools', false],
      ['This machine', true],
    ]);
  });

  test('a phone is shown the list when no tab is named and the panel (with a way back) when one is', async () => {
    const bare = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings' });
    view = bare.view;
    await settle();
    expect(view.container.querySelector('.fy-settings')?.getAttribute('data-settings-open')).toBe('list');
    await view.unmount();

    const named = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings/demo/two' });
    view = named.view;
    await settle();
    expect(view.container.querySelector('.fy-settings')?.getAttribute('data-settings-open')).toBe('panel');
    expect(view.container.querySelector('.fy-settings-back')?.getAttribute('href')).toBe('/d/d1/settings');
    expect(view.container.querySelector('.fy-settings-page h2.fy-settings-title')?.textContent).toBe('Tab two');
    expect(view.container.querySelector('.fy-settings-nav [aria-current="page"]')?.textContent).toBe('Tab two');
  });
});

describe('picking a Settings tab shows it', () => {
  test('a tab the address names is a labelled region that takes focus; bare /settings steals none', async () => {
    const named = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings/demo/two' });
    view = named.view;
    await settle();
    const page = view.container.querySelector('.fy-settings-page') as HTMLElement;
    expect(page.tagName).toBe('SECTION');
    expect(page.getAttribute('aria-label')).toBe('Tab two');
    expect(document.activeElement).toBe(page);
    await view.unmount();

    const bare = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings' });
    view = bare.view;
    await settle();
    expect(view.container.querySelector('.fy-settings-page')?.getAttribute('aria-label')).toBe('Tab one');
    expect(document.activeElement).not.toBe(view.container.querySelector('.fy-settings-page'));
  });

  test('clicking another tab moves focus to its page', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings' });
    view = app.view;
    await settle();
    const link = [...view.container.querySelectorAll('a')].find(a => a.textContent === 'Tab two') as HTMLElement;
    await interact(() => link.click());
    await settle();
    const page = view.container.querySelector('.fy-settings-page') as HTMLElement;
    expect(page.getAttribute('aria-label')).toBe('Tab two');
    expect(document.activeElement).toBe(page);
  });
});
