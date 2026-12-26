/** Panel vocabulary and open actions. These describe what may be opened; WorkspaceInstances owns the open tabs. */

import type { PanelInstanceGlyph, PanelInstanceState, PanelInstanceStatus } from '@ferretry/kernel/manifest';
import type { PanelRef } from '../layout/engine.ts';

/** The chat's own chip: always first, always there. */
export const CHAT_TAB = 'chat';
export const phoneChipId = (rowId: string, key: string): string => `${rowId}-chip-${encodeURIComponent(key)}`;

export interface PhoneTab {
  /** `chat`, or a panel's `<plugin>.<id>`. */
  readonly key: string;
  readonly label: string;
  /** Who opened it, whether it ended and whether a ferret or job is using it: set only on instance tabs. */
  readonly opener?: string;
  readonly state?: PanelInstanceState;
  readonly inUse?: boolean;
  /** The panel that owns an instance tab (`terminals.terminals`); absent on a panel's own tab. */
  readonly panel?: string;
  /** What the panel says the instance is doing, its kind, and the page's own icon (`workspace-instances.ts`). */
  readonly status?: PanelInstanceStatus;
  readonly glyph?: PanelInstanceGlyph;
  readonly favicon?: string;
  readonly iconNote?: string;
}

/** What a tab says besides its name, as one line for its tooltip and the grid: "Opened by Kit · in use · ended". */
export function tabNote(tab: PhoneTab): string {
  const parts: string[] = [];
  if (tab.opener !== undefined) parts.push(`Opened by ${tab.opener}`);
  if (tab.inUse === true) parts.push('in use');
  if (tab.state === 'ended') parts.push('ended');
  if (tab.iconNote !== undefined) parts.push(tab.iconNote);
  return parts.join(' · ');
}

/** A panel's key: the plugin that provides it and its id, as `PanelSlot` marks it (`data-panel`). */
export const panelKey = (panel: Pick<PanelRef, 'plugin' | 'id'>): string => `${panel.plugin}.${panel.id}`;

/** What v4's chips were called, in v4's order: Chat, Console, Processes, then terminals, browser pages, files. */
const KNOWN: Readonly<Record<string, { readonly label: string; readonly rank: number }>> = {
  console: { label: 'Console', rank: 1 },
  processes: { label: 'Processes', rank: 2 },
  terminals: { label: 'Terminals', rank: 3 },
  browser: { label: 'Browser', rank: 4 },
  files: { label: 'Files', rank: 5 },
  topic: { label: 'Topic', rank: 6 },
  'ferret-agenda': { label: 'Agenda', rank: 6 },
  queue: { label: 'Queue', rank: 6 },
  'cards-of-ferret': { label: 'Tasks', rank: 6 },
  'ferret-info': { label: 'Info', rank: 6 },
  'ferret-runtime': { label: 'Runtime', rank: 6 },
  'ferret-warden': { label: 'Warden', rank: 6 },
  'mcp-servers': { label: 'MCP', rank: 6 },
  pack: { label: 'Pack', rank: 6 },
  skills: { label: 'Skills', rank: 6 },
  usage: { label: 'Usage', rank: 6 },
  context: { label: 'Context', rank: 6 },
  insights: { label: 'Insights', rank: 6 },
};

/** A panel nobody named here: its id, in words ("my-panel" → "My panel"). */
const titleOf = (id: string): string => {
  const words = id.replaceAll('-', ' ').trim();
  return words === '' ? id : words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * A FERRET WITH NO PANE (its agent is an ACP process, not a tmux pane): there is no terminal to show or list processes under.
 * The Console tab becomes the Agent process card (the Terminals plugin draws it in the same panel), and Processes is not offered.
 * Whether a ferret has a pane is the page's to say (`paneless`); a layout that lists neither panel is unchanged.
 */
const PANE_ONLY_PANELS: readonly string[] = ['processes'];
const PANELESS_LABELS: Readonly<Record<string, string>> = { console: 'Agent process' };

/** The side panels a ferret can use: all of them, or without the ones that need a pane when it has none. */
export const panelsOf = (panels: readonly PanelRef[], paneless: boolean): readonly PanelRef[] =>
  paneless ? panels.filter(panel => !PANE_ONLY_PANELS.includes(panel.id)) : panels;

/**
 * THE PANEL WHOSE TAB IS THERE FROM THE START, right after Chat: a ferret's topic, which the owner looks for beside the chat. The tab is the
 * shell's own word: nothing is read for it until it is pressed (a panel that is not on show asks the machine nothing), so it is there
 * whether or not the ferret has a topic, and it is left out where the machine does not run the plugin.
 */
export const STANDING_PANEL = { plugin: 'topics', id: 'topic' } as const;
export const isStandingPanel = (panel: Pick<PanelRef, 'plugin' | 'id'>): boolean =>
  panel.plugin === STANDING_PANEL.plugin && panel.id === STANDING_PANEL.id;

/** The chip row: Chat first, then the panels the layout placed, v4's own first and the rest in the layout's order. */
export function phoneTabs(placed: readonly PanelRef[], paneless = false): readonly PhoneTab[] {
  const panels = panelsOf(placed, paneless);
  const ranked = panels.map((panel, index) => ({
    index,
    rank: KNOWN[panel.id]?.rank ?? 6,
    tab: {
      key: panelKey(panel),
      label: (paneless ? PANELESS_LABELS[panel.id] : undefined) ?? KNOWN[panel.id]?.label ?? titleOf(panel.id),
    },
  }));
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return [{ key: CHAT_TAB, label: 'Chat' }, ...ranked.map(entry => entry.tab)];
}

/** What "+" can open: a panel's own act. `action` is what the panel is asked (absent: showing the panel is the act). */
export interface NewTabChoice {
  readonly id: string;
  readonly label: string;
  /** The panel that owns the act. */
  readonly panel: string;
  /** The owning panel's id (`browser`), which names its icon. */
  readonly panelId: string;
  /** The group it is filed under in the + menu (`Live`, `Work`, …): `groupTabs`' own groups. */
  readonly group: string;
  readonly action?: PanelAction;
}

/** The acts a host may ask a panel for. A panel answers the ones it owns and ignores the rest. */
type PanelAction = 'new-terminal' | 'new-page';

const CHOICES: readonly {
  readonly id: NewTabChoice['id'];
  readonly label: string;
  readonly panelId: string;
  readonly action?: PanelAction;
}[] = [
  { id: 'new-terminal', label: 'New terminal', panelId: 'terminals', action: 'new-terminal' },
  { id: 'new-browser', label: 'New page', panelId: 'browser', action: 'new-page' },
  { id: 'open-file', label: 'Files', panelId: 'files' },
];

/**
 * EVERY PANEL THE LAYOUT PLACES, as a "+" choice: the acts that open a new thing (a terminal, a page) and Files first, then the
 * rest, all filed under the groups the tab bar already uses (`GROUPS`). The menu lists them all at once; there is no second step.
 */
export function newTabChoices(panels: readonly PanelRef[]): readonly NewTabChoice[] {
  const choices: (NewTabChoice & { readonly rank: readonly [number, number, number] })[] = [];
  const add = (choice: Omit<NewTabChoice, 'group'>, act: number, rank: number): void => {
    const group = groupIndexOf(choice.panelId);
    choices.push({ ...choice, group: GROUPS[group]?.label ?? OTHER_GROUP, rank: [group, act, rank] });
  };
  for (const [index, choice] of CHOICES.entries()) {
    const panel = panels.find(candidate => candidate.id === choice.panelId);
    if (panel === undefined) continue;
    add(
      {
        id: choice.id,
        label: choice.label,
        panel: panelKey(panel),
        panelId: panel.id,
        ...(choice.action === undefined ? {} : { action: choice.action }),
      },
      0,
      index,
    );
  }
  for (const [index, panel] of panels.entries()) {
    if (CHOICES.some(choice => choice.panelId === panel.id)) continue;
    add(
      {
        id: panelKey(panel),
        panel: panelKey(panel),
        panelId: panel.id,
        label: KNOWN[panel.id]?.label ?? titleOf(panel.id),
      },
      1,
      index,
    );
  }
  return choices
    .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2])
    .map(({ rank: _rank, ...choice }) => choice);
}

/** The tab a chip key names, or Chat when it names nothing now (a panel the layout no longer places). */
export const tabOrChat = (tabs: readonly PhoneTab[], key: string): string =>
  tabs.some(tab => tab.key === key) ? key : CHAT_TAB;

/**
 * WHICH TABS A ROW OF A GIVEN WIDTH CAN SHOW WHOLE. A phone's row is one line and never shows half a label: the tabs that fit
 * stay (in order), the rest go behind a "More" button, and the tab on show is always among those drawn, taking the place of the
 * last one that fits (so choosing a tab from "More" puts it in the row). `widths` are the tabs' own widths, `gap` the space between
 * two, `room` the width the row has once the button (`more`, with its own gap) is reserved. A row not measured yet (`room` of 0
 * or less) shows every tab, and the first tab is never hidden.
 */
export function fitTabs(
  tabs: readonly PhoneTab[],
  widths: ReadonlyMap<string, number>,
  active: string,
  { room, gap, more }: { readonly room: number; readonly gap: number; readonly more: number },
): { readonly shown: readonly PhoneTab[]; readonly hidden: readonly PhoneTab[] } {
  const widthOf = (tab: PhoneTab): number => widths.get(tab.key) ?? 0;
  const span = (list: readonly PhoneTab[]): number =>
    list.reduce((sum, tab) => sum + widthOf(tab), 0) + gap * Math.max(0, list.length - 1);
  if (room <= 0 || span(tabs) <= room + more + gap) return { shown: tabs, hidden: [] };
  const budget = room;
  const chosen: PhoneTab[] = [];
  for (const tab of tabs) {
    if (chosen.length > 0 && span([...chosen, tab]) > budget) break;
    chosen.push(tab);
  }
  const current = tabs.find(tab => tab.key === active);
  if (current !== undefined && !chosen.includes(current)) {
    while (chosen.length > 1 && span([...chosen, current]) > budget) chosen.pop();
    chosen.push(current);
  }
  return { shown: chosen, hidden: tabs.filter(tab => !chosen.includes(tab)) };
}

/** WAI-ARIA tab keys over the chips. No wrap: the row has two real ends. */
export function nextTab(tabs: readonly PhoneTab[], current: string, key: string): string | null {
  const index = tabs.findIndex(tab => tab.key === current);
  if (index === -1) return null;
  const at = (target: number): string | null => tabs[target]?.key ?? null;
  switch (key) {
    case 'ArrowRight':
      return at(index + 1);
    case 'ArrowLeft':
      return at(index - 1);
    case 'Home':
      return at(0);
    case 'End':
      return at(tabs.length - 1);
    default:
      return null;
  }
}

/** Whether the layout placed the panel with this id (`insights`) in the side column. */
export const panelPlaced = (panels: readonly PanelRef[], panelId: string): boolean =>
  panels.some(candidate => candidate.id === panelId);

/**
 * Beside the chat every panel of an OPEN side column is on screen, so asking for one only scrolls the column to it (a
 * column taller than the window would otherwise leave a click with nothing to show); the workspace opens a closed column
 * first (`ferret-workspace.tsx`). A panel nobody placed is ignored.
 */
export function revealPanel(panels: readonly PanelRef[], panelId: string): void {
  const panel = panels.find(candidate => candidate.id === panelId);
  if (panel === undefined) return;
  document
    .querySelector(`[data-slot="ferret.side"] [data-panel="${panelKey(panel)}"]`)
    ?.scrollIntoView?.({ block: 'nearest' });
}

/**
 * Whether an address asks the ferret page to show one of the ferret's files (`?file=<path>`, how Projects' file finder
 * lands on a file). The Files panel reads and checks the path itself; the page only needs to bring that panel on screen.
 */
export const addressNamesFile = (search: string): boolean => (new URLSearchParams(search).get('file') ?? '') !== '';

/**
 * THE SIDE COLUMN'S TAB GROUPS. Twenty tabs in one row read as a jumble, so each is filed under what it is FOR: Live (what the
 * agent is running now), Work (what it was asked and who helps), Setup (what it may use and how it is told) and Stats (what it
 * cost and learned). The groups and their tabs are in this order; a panel nobody filed here goes last, under Other, in the
 * layout's order. Console is first, so it is still the tab the column opens on.
 */
const GROUPS: readonly { readonly label: string; readonly panels: readonly string[] }[] = [
  { label: 'Live', panels: ['console', 'processes', 'terminals', 'browser', 'files', 'phones'] },
  { label: 'Work', panels: ['topic', 'ferret-agenda', 'cards-of-ferret', 'queue', 'pack'] },
  {
    label: 'Setup',
    panels: ['ferret-info', 'ferret-runtime', 'ferret-warden', 'mcp-servers', 'skills', 'instructions'],
  },
  { label: 'Stats', panels: ['usage', 'context', 'time', 'insights'] },
];
const OTHER_GROUP = 'Other';

export interface TabGroup {
  readonly label: string;
  readonly tabs: readonly PhoneTab[];
}

/** A tab key's panel id (`terminals.console` → `console`; an instance's `terminals.terminals:t1` → `terminals`). */
export const panelIdOf = (key: string): string => key.slice(key.indexOf('.') + 1).split(':', 1)[0] ?? key;

/** Which group a panel id is filed under: its index in `GROUPS`, or past the end (Other). */
const groupIndexOf = (panelId: string): number => {
  const index = GROUPS.findIndex(group => group.panels.includes(panelId));
  return index === -1 ? GROUPS.length : index;
};

/** The tabs filed under their groups, in the groups' order; a group with no tab here is left out. */
export function groupTabs(tabs: readonly PhoneTab[]): readonly TabGroup[] {
  const filed = new Set<string>();
  const groups: TabGroup[] = [];
  for (const group of GROUPS) {
    const own = group.panels.flatMap(id => tabs.filter(tab => panelIdOf(tab.key) === id));
    for (const tab of own) filed.add(tab.key);
    if (own.length > 0) groups.push({ label: group.label, tabs: own });
  }
  const rest = tabs.filter(tab => !filed.has(tab.key));
  return rest.length === 0 ? groups : [...groups, { label: OTHER_GROUP, tabs: rest }];
}

/**
 * THE WIDE SIDE COLUMN'S TABS: the same tabs the phone has, without Chat (the chat is the page beside the column), in their
 * groups' order (`groupTabs`). Console comes first, so it is the tab the column opens on and the first thing the owner finds.
 */
export const sideTabs = (panels: readonly PanelRef[], paneless = false): readonly PhoneTab[] =>
  groupTabs(phoneTabs(panels, paneless).slice(1)).flatMap(group => group.tabs);

/** The side tab a key names, or the first one when it names nothing now (nothing chosen yet, or a panel no longer placed). */
export const sideTabOrFirst = (tabs: readonly PhoneTab[], key: string | undefined): string =>
  tabs.find(tab => tab.key === key)?.key ?? tabs[0]?.key ?? '';

/**
 * WHAT THE AGENT PROCESS CARD SAYS about a ferret that has no pane. The chat reads the ferret, so it hands these over (as the
 * `agentProcess` prop of the side panels); the panel that draws the card narrows them again. Instants are ISO-8601 strings.
 */
export interface AgentProcessFacts {
  /** Ferrets' four states: the process is `starting`, `working` a turn, `idle` between turns, or `stopped`. */
  readonly state: 'starting' | 'working' | 'idle' | 'stopped';
  /** When the ferret was started. */
  readonly startedAt?: string;
  /** When its last turn began or ended, as the turn watch recorded it. */
  readonly lastTurnAt?: string;
  /** The runner's own sentence for a turn a daemon restart cut off, while it is still the ferret's last word. */
  readonly interrupted?: string;
}
