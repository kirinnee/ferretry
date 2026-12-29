/**
 * THE UNIFIED TAB BAR: every tab but Chat leads with what it is and ends with what it is doing (a status with its own shape and
 * word), the bar runs along the top or down a rail, and "+" lists every panel at once, grouped, filterable once it is long.
 */
import { describe, expect, it } from 'bun:test';
import { filterMenuItems } from '../../../src/ui/context-menu.tsx';
import type { NewTabChoice, PhoneTab } from '../../../src/shell/ferret-workspace-model.ts';
import { PageCoveredProvider } from '../../../src/shell/overlay-layers.tsx';
import { newTabItems, SideTabRow } from '../../../src/shell/side-tab-row.tsx';
import { statusOf } from '../../../src/shell/tab-glyphs.tsx';
import { interact, mount, must } from '../../support/dom.ts';

const FAVICON = 'data:image/png;base64,iVBORw0KGgo=';
const TABS: readonly PhoneTab[] = [
  { key: 'chat', label: 'Chat' },
  {
    key: 'browsers.browser:a',
    label: 'Grafana',
    panel: 'browsers.browser',
    glyph: 'browser',
    status: 'working',
    favicon: FAVICON,
  },
  { key: 'browsers.browser:b', label: 'Claims', panel: 'browsers.browser', glyph: 'browser', status: 'needs-you' },
  { key: 'terminals.terminals:t', label: 'dev', panel: 'terminals.terminals', glyph: 'terminal', status: 'error' },
  { key: 'ferrets.files', label: 'Browse files', panel: 'ferrets.files' },
  { key: 'terminals.terminals:z', label: 'old', panel: 'terminals.terminals', glyph: 'terminal', state: 'ended' },
];
const choice = (id: string, panelId: string, group: string, label = id): NewTabChoice => ({
  id,
  label,
  panel: `p.${panelId}`,
  panelId,
  group,
});
const render = (extra: Partial<Parameters<typeof SideTabRow>[0]> = {}) => (
  <SideTabRow
    rowId="r"
    tabs={TABS}
    active="chat"
    onSelect={() => {}}
    onClose={async () => {}}
    choices={[]}
    onChoose={() => {}}
    {...extra}
  />
);

describe('the tabs under an open item', () => {
  it('are out of use on a phone, where a press there only closes the item, and in use beside a wide chat', async () => {
    const inert = async (covered: boolean, grid: boolean): Promise<boolean> => {
      const view = await mount(<PageCoveredProvider value={covered}>{render({ grid })}</PageCoveredProvider>);
      const row = view.container.querySelector('[data-side-tab-row]');
      const answer = row?.hasAttribute('inert') === true;
      await view.unmount();
      return answer;
    };
    expect(await inert(true, true), 'a phone, an item open').toBe(true);
    expect(await inert(false, true), 'a phone, no item').toBe(false);
    expect(await inert(true, false), 'beside a wide chat').toBe(false);
  });
});

describe('what a tab says it is doing', () => {
  it('reads what the panel reported, ended, or the instance’s own inUse; never a guess', () => {
    expect(statusOf({ key: 'a', label: 'a', status: 'needs-you' })).toBe('needs-you');
    expect(statusOf({ key: 'a', label: 'a', status: 'working', state: 'ended' })).toBe('ended');
    expect(statusOf({ key: 'a', label: 'a', inUse: true })).toBe('working');
    expect(statusOf({ key: 'a', label: 'a' })).toBe('idle');
  });

  it('draws every status as its own shape with its word, Chat none, and a favicon or a glyph before the title', async () => {
    const view = await mount(render());
    try {
      const mark = (key: string) => view.container.querySelector(`[data-phone-chip="${key}"] [data-tab-status]`);
      expect(mark('chat')).toBeNull();
      expect(
        view.container.querySelector(
          '[data-phone-chip="chat"] [data-tab-favicon], [data-phone-chip="chat"] [data-tab-glyph]',
        ),
      ).toBeNull();
      const shapes = ['browsers.browser:a', 'browsers.browser:b', 'terminals.terminals:t', 'terminals.terminals:z'].map(
        key => {
          const found = must(mark(key), key);
          return [
            found.getAttribute('data-status-word'),
            found.querySelector('svg')?.getAttribute('class')?.split(' ')[1],
          ];
        },
      );
      expect(shapes.map(([word]) => word)).toEqual(['Working', 'Needs you', 'Error', 'Ended']);
      // four different icons: the word never rests on colour alone
      expect(new Set(shapes.map(([, icon]) => icon)).size).toBe(4);
      // a tab doing nothing draws no mark, reserves no gap and says no "Idle"
      const idle = must(view.container.querySelector('[data-phone-chip="ferrets.files"]'), 'idle tab');
      expect(idle.querySelector('[data-tab-status]')).toBeNull();
      expect(idle.getAttribute('title')).not.toContain('Idle');
      expect(idle.getAttribute('aria-description')).toBeNull();
      expect(
        view.container.querySelector<HTMLImageElement>('[data-phone-chip="browsers.browser:a"] [data-tab-favicon]')
          ?.src,
      ).toBe(FAVICON);
      expect(
        view.container
          .querySelector('[data-phone-chip="browsers.browser:b"] [data-tab-glyph]')
          ?.getAttribute('data-tab-glyph'),
        'a page with no icon draws the neutral globe',
      ).toBe('browser');
      expect(
        view.container
          .querySelector('[data-phone-chip="terminals.terminals:t"] [data-tab-glyph]')
          ?.getAttribute('data-tab-glyph'),
      ).toBe('terminal');
      expect(
        view.container
          .querySelector('[data-phone-chip="ferrets.files"] [data-tab-glyph]')
          ?.getAttribute('data-tab-glyph'),
        'a panel’s own tab draws its panel’s icon',
      ).toBe('files');
    } finally {
      await view.unmount();
    }
  });

  it('keeps a tab’s accessible name its title and says the status in its description', async () => {
    const view = await mount(render());
    try {
      const tab = must(view.container.querySelector('[data-phone-chip="browsers.browser:b"]'), 'tab');
      expect(tab.getAttribute('aria-description')).toBe('Needs you');
      expect(tab.querySelector('[data-tab-status]')?.getAttribute('aria-hidden')).toBe('true');
      expect(tab.textContent).toBe('Claims');
    } finally {
      await view.unmount();
    }
  });

  it('says in the tab’s tooltip why a page has a globe and not its own icon', async () => {
    const { tabNote } = await import('../../../src/shell/ferret-workspace-model.ts');
    expect(tabNote({ key: 'k', label: 'Docs', iconNote: 'page icon not shown: over 8 KiB' } as never)).toBe(
      'page icon not shown: over 8 KiB',
    );
    expect(
      tabNote({
        key: 'k',
        label: 'Docs',
        opener: 'Kit',
        inUse: true,
        iconNote: 'no page icon (the page names none)',
      } as never),
    ).toBe('Opened by Kit · in use · no page icon (the page names none)');
  });

  it('falls back to the globe when the favicon will not decode', async () => {
    const view = await mount(render());
    try {
      const image = must(view.container.querySelector('[data-tab-favicon]'), 'favicon');
      await interact(() => image.dispatchEvent(new Event('error')));
      expect(view.container.querySelector('[data-tab-favicon]')).toBeNull();
      expect(
        view.container
          .querySelector('[data-phone-chip="browsers.browser:a"] [data-tab-glyph]')
          ?.getAttribute('data-tab-glyph'),
      ).toBe('browser');
    } finally {
      await view.unmount();
    }
  });
});

describe('the bar’s direction', () => {
  it('is a row by default and a rail when asked, with the arrows following the direction', async () => {
    const picked: string[] = [];
    const row = await mount(render());
    try {
      expect(row.container.querySelector('[role="tablist"]')?.getAttribute('aria-orientation')).toBe('horizontal');
    } finally {
      await row.unmount();
    }
    const rail = await mount(render({ orientation: 'vertical', onSelect: key => picked.push(key) }));
    try {
      expect(rail.container.querySelector('[data-side-tab-row]')?.getAttribute('data-tab-orientation')).toBe(
        'vertical',
      );
      expect(rail.container.querySelector('[role="tablist"]')?.getAttribute('aria-orientation')).toBe('vertical');
      const chat = must(rail.container.querySelector<HTMLButtonElement>('[data-phone-chip="chat"]'), 'chat');
      await interact(() => chat.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
      expect(picked).toEqual(['browsers.browser:a']);
    } finally {
      await rail.unmount();
    }
  });
});

describe('the + menu', () => {
  const MANY: readonly NewTabChoice[] = [
    choice('new-terminal', 'terminals', 'Live', 'New terminal'),
    choice('new-browser', 'browser', 'Live', 'New page'),
    choice('open-file', 'files', 'Live', 'Files'),
    choice('console', 'console', 'Live', 'Console'),
    choice('queue', 'queue', 'Work', 'Queue'),
    choice('agenda', 'ferret-agenda', 'Work', 'Agenda'),
    choice('warden', 'ferret-warden', 'Setup', 'Warden'),
    choice('mcp', 'mcp-servers', 'Setup', 'MCP'),
    choice('skills', 'skills', 'Setup', 'Skills'),
    choice('usage', 'usage', 'Stats', 'Usage'),
    choice('pack', 'pack-view', 'Other', 'Pack view'),
  ];

  it('lists every panel as one row with an icon, and a heading where a group starts', () => {
    const items = newTabItems(MANY, () => {});
    expect(items.map(item => item.label)).toEqual(MANY.map(item => item.label));
    expect(items.every(item => item.icon !== undefined)).toBe(true);
    expect(items.filter(item => item.heading !== undefined).map(item => item.heading)).toEqual([
      'Live',
      'Work',
      'Setup',
      'Stats',
      'Other',
    ]);
    expect(items[0]?.separatorBefore, 'no line above the first group').toBe(false);
    expect(items[4]?.separatorBefore, 'a line above the next group').toBe(true);
  });

  it('files nothing under headings while it is short', () => {
    expect(newTabItems(MANY.slice(0, 3), () => {}).some(item => item.heading !== undefined)).toBe(false);
  });

  it('keeps the rows that hold every typed word, and a heading follows its first remaining row', () => {
    const items = newTabItems(MANY, () => {});
    expect(filterMenuItems(items, '').length).toBe(items.length);
    const kept = filterMenuItems(items, 'WA');
    expect(kept.map(item => item.label)).toEqual(['Warden']);
    expect(kept[0]?.heading).toBe('Setup');
    expect(filterMenuItems(items, 'new pa').map(item => item.label)).toEqual(['New page']);
    expect(filterMenuItems(items, 'nothing like it')).toEqual([]);
  });

  it('opens with a filter field once there are more than ten, and without one when short', async () => {
    const long = await mount(render({ choices: MANY }));
    try {
      await interact(() => long.container.querySelector<HTMLButtonElement>('[data-phone-new-tab]')?.click());
      expect(document.querySelector('[data-menu-filter]')).not.toBeNull();
      expect(document.querySelectorAll('[role="menuitem"]').length).toBe(MANY.length);
      expect(document.body.textContent).not.toContain('More panels');
    } finally {
      await long.unmount();
    }
    const short = await mount(render({ choices: MANY.slice(0, 4) }));
    try {
      await interact(() => short.container.querySelector<HTMLButtonElement>('[data-phone-new-tab]')?.click());
      expect(document.querySelector('[data-menu-filter]')).toBeNull();
    } finally {
      await short.unmount();
    }
  });

  it('chooses the row a click names', async () => {
    const chosen: string[] = [];
    const view = await mount(render({ choices: MANY.slice(0, 4), onChoose: item => chosen.push(item.id) }));
    try {
      await interact(() => view.container.querySelector<HTMLButtonElement>('[data-phone-new-tab]')?.click());
      await interact(() => document.querySelector<HTMLButtonElement>('[data-menu-key="new-browser"]')?.click());
      expect(chosen).toEqual(['new-browser']);
    } finally {
      await view.unmount();
    }
  });
});
