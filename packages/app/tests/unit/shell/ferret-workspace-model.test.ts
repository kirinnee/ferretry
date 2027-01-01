import { describe, expect, test } from 'bun:test';
import { DEFAULT_LAYOUT } from '@ferretry/plugin-layouts/contract';
import {
  addressNamesFile,
  CHAT_TAB,
  groupTabs,
  newTabChoices,
  nextTab,
  panelKey,
  panelsOf,
  panelPlaced,
  phoneTabs,
  phoneChipId,
  revealPanel,
  sideTabOrFirst,
  sideTabs,
  tabOrChat,
} from '../../../src/shell/ferret-workspace-model.ts';
import { fitTabs } from '../../../src/ui/lib/fit-tabs.ts';
import { ensureDom } from '../../../src/testing/index.ts';

ensureDom();

const OWNER: Readonly<Record<string, string>> = {
  topic: 'topics',
  'ferret-agenda': 'agenda',
  rules: 'asks',
  queue: 'conversation',
  'cards-of-ferret': 'board',
  'project-side': 'pulls',
  loops: 'rounds',
  terminals: 'terminals',
  console: 'terminals',
  processes: 'terminals',
  browser: 'browsers',
  files: 'ferrets',
  'ferret-warden': 'warden',
  'mcp-servers': 'mcp',
  helpers: 'packs',
  skills: 'skills',
  instructions: 'ferrets',
  'ferret-info': 'ferrets',
  'ferret-runtime': 'ferrets',
  phones: 'devices',
  usage: 'usage',
  insights: 'usage',
};
const placed = (ids: readonly string[]) =>
  ids.map((id, order) => ({ plugin: OWNER[id] ?? 'other', id, slot: 'ferret.side', order }));
const DEFAULT = placed(DEFAULT_LAYOUT.panels['ferret.side'] ?? []);

test('file tab IDs are single ARIA tokens and stay distinct across paths and rows', () => {
  const key = 'ferrets.files:notes/my file.txt';
  const id = phoneChipId('row-1', key);
  expect(id).not.toMatch(/\s/);
  expect(id).not.toBe(phoneChipId('row-1', 'ferrets.files:notes/my%20file.txt'));
  expect(id).not.toBe(phoneChipId('row-2', key));
});

describe('the phone ferret page’s chips', () => {
  test('Chat first, then v4’s own in v4’s order: Console, Processes, Terminals, Browser, Files', () => {
    const labels = phoneTabs(DEFAULT).map(tab => tab.label);
    expect(labels.slice(0, 6)).toEqual(['Chat', 'Console', 'Processes', 'Terminals', 'Browser', 'Files']);
  });

  test('every panel the default layout places is a chip, once, in the layout’s order after v4’s own', () => {
    const tabs = phoneTabs(DEFAULT);
    expect(tabs).toHaveLength(DEFAULT.length + 1);
    expect(new Set(tabs.map(tab => tab.key)).size).toBe(tabs.length);
    expect(tabs.slice(6).map(tab => tab.label)).toEqual([
      'Topics',
      'Agenda',
      'Rules',
      'Queue',
      'Tasks',
      'Project',
      'Loops',
      'Phones',
      'Warden',
      'MCP',
      'Pack',
      'Skills',
      'Instructions',
      'Info',
      'Runtime',
      'Usage',
      'Context',
      'Time',
      'Insights',
    ]);
  });

  test('a panel nobody named gets its id, in words, after the rest', () => {
    const tabs = phoneTabs(placed(['my-new-panel', 'files']));
    expect(tabs.map(tab => tab.label)).toEqual(['Chat', 'Files', 'My new panel']);
  });

  test('a layout with no side panels has only Chat', () => {
    expect(phoneTabs([]).map(tab => tab.key)).toEqual([CHAT_TAB]);
  });

  test('a chip is keyed by plugin and id, as PanelSlot marks the panel', () => {
    expect(panelKey({ plugin: 'terminals', id: 'terminals' })).toBe('terminals.terminals');
  });

  test('a chip for a panel the layout no longer places falls back to Chat', () => {
    const tabs = phoneTabs(placed(['files']));
    expect(tabOrChat(tabs, 'ferrets.files')).toBe('ferrets.files');
    expect(tabOrChat(tabs, 'terminals.terminals')).toBe(CHAT_TAB);
  });
});

describe('the "+" menu', () => {
  test('opens with the acts that start something: New terminal, New page, Files — each naming the panel that owns the act', () => {
    expect(newTabChoices(DEFAULT).slice(0, 3)).toEqual([
      {
        id: 'new-terminal',
        label: 'New terminal',
        panel: 'terminals.terminals',
        panelId: 'terminals',
        group: 'Live',
        action: 'new-terminal',
      },
      {
        id: 'new-browser',
        label: 'New page',
        panel: 'browsers.browser',
        panelId: 'browser',
        group: 'Live',
        action: 'new-page',
      },
      { id: 'open-file', label: 'Files', panel: 'ferrets.files', panelId: 'files', group: 'Live' },
    ]);
  });

  test('lists EVERY placed panel at once, filed by group in the tab bar’s own group order, with no "More" entry', () => {
    const choices = newTabChoices(DEFAULT);
    const panelIds = new Set(DEFAULT.map(panel => panel.id));
    for (const choice of choices) expect(panelIds.has(choice.panelId)).toBe(true);
    // every placed panel is reachable: the acts stand for terminals / browser / files, the rest are one row each
    expect(new Set(choices.map(choice => choice.panelId))).toEqual(panelIds);
    expect(choices.some(choice => /more/i.test(choice.label))).toBe(false);
    const order = ['Live', 'Work', 'Setup', 'Stats', 'Other'];
    const groups = choices.map(choice => choice.group);
    expect(groups).toEqual([...groups].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
  });

  test('a panel nobody filed goes last, under Other', () => {
    const last = newTabChoices([...DEFAULT, { plugin: 'packs', id: 'pack-view' } as never]).at(-1);
    expect(last).toMatchObject({ panelId: 'pack-view', group: 'Other', label: 'Pack view' });
  });

  test('omits what the layout did not place (a choice a surface does not offer is not listed)', () => {
    expect(newTabChoices(placed(['files', 'console'])).map(choice => choice.id)).toEqual([
      'open-file',
      'terminals.console',
    ]);
    expect(newTabChoices([])).toEqual([]);
  });
});

describe('the chip row’s keys', () => {
  const tabs = phoneTabs(DEFAULT);
  test('arrows move one chip, Home and End jump, and there is no wrap', () => {
    expect(nextTab(tabs, CHAT_TAB, 'ArrowRight')).toBe('terminals.console');
    expect(nextTab(tabs, CHAT_TAB, 'ArrowLeft')).toBeNull();
    expect(nextTab(tabs, 'terminals.console', 'Home')).toBe(CHAT_TAB);
    expect(nextTab(tabs, CHAT_TAB, 'End')).toBe('usage.insights');
    expect(nextTab(tabs, 'usage.insights', 'ArrowRight')).toBeNull();
    expect(nextTab(tabs, CHAT_TAB, 'a')).toBeNull();
    expect(nextTab(tabs, 'nope', 'ArrowRight')).toBeNull();
  });
});

describe('asking for another panel of the page (a panel that links to a sibling)', () => {
  test('says whether the layout placed the panel, by its id', () => {
    expect(panelPlaced(DEFAULT, 'insights')).toBe(true);
    expect(panelPlaced(placed(['files']), 'insights')).toBe(false);
    expect(panelPlaced([], 'insights')).toBe(false);
  });

  test('beside the chat it scrolls the side column to the panel, and ignores one nobody placed', () => {
    const column = document.createElement('div');
    column.dataset.slot = 'ferret.side';
    const panel = document.createElement('div');
    panel.dataset.panel = 'usage.insights';
    const scrolled: unknown[] = [];
    panel.scrollIntoView = (options?: boolean | ScrollIntoViewOptions) => void scrolled.push(options);
    column.append(panel);
    document.body.append(column);
    try {
      revealPanel(DEFAULT, 'insights');
      expect(scrolled).toEqual([{ block: 'nearest' }]);
      revealPanel(placed(['files']), 'insights');
      revealPanel(DEFAULT, 'files');
      expect(scrolled).toHaveLength(1);
    } finally {
      column.remove();
    }
  });

  test('a browser without scrollIntoView still answers', () => {
    const column = document.createElement('div');
    column.dataset.slot = 'ferret.side';
    const panel = document.createElement('div');
    panel.dataset.panel = 'usage.insights';
    (panel as { scrollIntoView?: unknown }).scrollIntoView = undefined;
    column.append(panel);
    document.body.append(column);
    try {
      expect(() => revealPanel(DEFAULT, 'insights')).not.toThrow();
    } finally {
      column.remove();
    }
  });
});

describe('addressNamesFile', () => {
  test('is true only for an address carrying a non-empty ?file=', () => {
    expect(addressNamesFile('?file=src%2Fentry-ts')).toBe(true);
    expect(addressNamesFile('?find=a&file=a.ts')).toBe(true);
    for (const search of ['', '?file=', '?find=entry', '?files=a.ts']) expect(addressNamesFile(search)).toBe(false);
  });
});

describe('the wide side column’s tabs', () => {
  test('are the phone’s chips without Chat, in their groups’ order, Console first, so it is the tab the column opens on', () => {
    const tabs = sideTabs(DEFAULT);
    expect(tabs.map(tab => tab.label).sort()).toEqual(
      phoneTabs(DEFAULT)
        .map(tab => tab.label)
        .slice(1)
        .sort(),
    );
    expect(tabs.some(tab => tab.key === CHAT_TAB)).toBe(false);
    expect(tabs[0]?.label).toBe('Console');
    expect(sideTabOrFirst(tabs, undefined)).toBe(tabs[0]?.key ?? '');
  });

  test('keep a chosen tab, and fall back to the first when it is no longer placed', () => {
    const tabs = sideTabs(DEFAULT);
    const second = tabs[1]?.key ?? '';
    expect(sideTabOrFirst(tabs, second)).toBe(second);
    expect(sideTabOrFirst(tabs, 'gone.panel')).toBe(tabs[0]?.key ?? '');
    expect(sideTabOrFirst([], 'x')).toBe('');
  });
});

describe('the side column files its tabs under named groups', () => {
  const labelsOf = (groups: ReturnType<typeof groupTabs>) =>
    groups.map(group => [group.label, group.tabs.map(tab => tab.label)]);

  test('the default layout’s tabs are Live, Work, Setup and Stats, each tab under what it is for', () => {
    expect(labelsOf(groupTabs(sideTabs(DEFAULT)))).toEqual([
      ['Live', ['Console', 'Processes', 'Terminals', 'Browser', 'Files', 'Phones']],
      ['Work', ['Topics', 'Agenda', 'Rules', 'Tasks', 'Project', 'Loops', 'Queue', 'Pack']],
      ['Setup', ['Info', 'Runtime', 'Warden', 'MCP', 'Skills', 'Instructions']],
      ['Stats', ['Usage', 'Context', 'Time', 'Insights']],
    ]);
  });

  test('every tab is in exactly one group, and sideTabs is the groups flattened', () => {
    const tabs = sideTabs(DEFAULT);
    expect(groupTabs(tabs).flatMap(group => group.tabs)).toEqual([...tabs]);
    expect(tabs).toHaveLength(DEFAULT.length);
  });

  test('a panel nobody filed goes last, under Other, and an empty group is left out', () => {
    const tabs = sideTabs(placed(['usage', 'my-panel', 'console']));
    expect(labelsOf(groupTabs(tabs))).toEqual([
      ['Live', ['Console']],
      ['Stats', ['Usage']],
      ['Other', ['My panel']],
    ]);
  });
});

describe('fitTabs: a phone row shows whole tabs and puts the rest behind More', () => {
  const tabs = ['chat', 'console', 'processes', 'terminals', 'browser'].map(key => ({ key, label: key }));
  // Every tab is 80 wide, two apart; the "More" button is 44.
  const widths = new Map(tabs.map(tab => [tab.key, 80]));
  const geometry = (room: number) => ({ room, gap: 2, more: 44 });
  const keys = (list: readonly { readonly key: string }[]): string[] => list.map(tab => tab.key);

  test('shows every tab, and no More, when they all fit (the button needs no room then)', () => {
    // 5 x 80 + 4 x 2 = 408 fits a room of 408 - 46 + 46.
    const fit = fitTabs(tabs, widths, 'chat', geometry(362));
    expect(keys(fit.shown)).toEqual(keys(tabs));
    expect(fit.hidden).toEqual([]);
  });

  test('keeps the tabs that fit, in order, and hides the rest', () => {
    // room 250: 80 + 2 + 80 + 2 + 80 = 244 fits three; a fourth would need 326.
    const fit = fitTabs(tabs, widths, 'chat', geometry(250));
    expect(keys(fit.shown)).toEqual(['chat', 'console', 'processes']);
    expect(keys(fit.hidden)).toEqual(['terminals', 'browser']);
  });

  test('the tab on show always takes a place, in place of the last one that fits', () => {
    const fit = fitTabs(tabs, widths, 'browser', geometry(250));
    expect(keys(fit.shown)).toEqual(['chat', 'console', 'browser']);
    expect(keys(fit.hidden)).toEqual(['processes', 'terminals']);
  });

  test('never hides the first tab, however little room there is', () => {
    const fit = fitTabs(tabs, widths, 'chat', geometry(10));
    expect(keys(fit.shown)).toEqual(['chat']);
  });

  test('a row that is not measured yet shows every tab', () => {
    expect(fitTabs(tabs, new Map(), 'chat', geometry(0)).hidden).toEqual([]);
  });
});

describe('a ferret with no pane (an agent process on the ACP runner)', () => {
  test('has no Processes tab, and its Console tab is the Agent process card, named so', () => {
    const labels = phoneTabs(DEFAULT, true).map(tab => tab.label);
    expect(labels.slice(0, 5)).toEqual(['Chat', 'Agent process', 'Terminals', 'Browser', 'Files']);
    expect(labels).not.toContain('Console');
    expect(labels).not.toContain('Processes');
  });

  test('the side column drops the same tab and keeps the rest in order', () => {
    expect(
      sideTabs(DEFAULT, true)
        .map(tab => tab.label)
        .slice(0, 4),
    ).toEqual(['Agent process', 'Terminals', 'Browser', 'Files']);
  });

  test('a tmux ferret keeps Console and Processes', () => {
    expect(
      phoneTabs(DEFAULT, false)
        .map(tab => tab.label)
        .slice(0, 3),
    ).toEqual(['Chat', 'Console', 'Processes']);
    expect(
      sideTabs(DEFAULT)
        .map(tab => tab.label)
        .slice(0, 2),
    ).toEqual(['Console', 'Processes']);
  });

  test('panelsOf leaves a layout with neither panel as it is', () => {
    const none = placed(['files']);
    expect(panelsOf(none, true)).toEqual(none);
    expect(panelsOf(DEFAULT, true).map(panel => panel.id)).not.toContain('processes');
    expect(panelsOf(DEFAULT, true).map(panel => panel.id)).toContain('console');
    expect(panelsOf(DEFAULT, false)).toBe(DEFAULT);
  });
});
