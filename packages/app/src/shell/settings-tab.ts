import { SETTINGS_GROUPS, settingsGroupOf, type SettingsTabDecl } from '@ferretry/kernel/manifest';

/**
 * WHICH SETTINGS TAB AN ADDRESS NAMES. `/d/<daemon>/settings/<plugin>` is that plugin's first tab,
 * `/d/<daemon>/settings/<plugin>/<tab>` one of its tabs, and a bare `/d/<daemon>/settings/<tab>` the tab of that id
 * (what a person types, since a tab's name is what the strip shows). A name nothing answers to is `missing`: the page
 * says so, because opening the first tab for it (v4 had no such address) looked like a bug that hid the typo.
 */
export interface SettingsTabEntry {
  readonly plugin: string;
  readonly id: string;
}

export type SettingsTabChoice<T extends SettingsTabEntry> =
  | { readonly kind: 'tab'; readonly tab: T }
  | { readonly kind: 'missing'; readonly name: string }
  | { readonly kind: 'none' };

/**
 * SETTINGS TABS THAT MOVED: an address that named a tab which is gone now opens the tab that took its place. Keyed by the old
 * `<plugin>/<tab>`; the shell answers it, never the plugin, so it holds when the old plugin is off, from a saved link and from the
 * Back button, and the address bar keeps what was typed. (The sibling of `RENAMED_PANELS` in `layout/layout.ts`.)
 *   plugin-host/plugins  ->  kernel/plugins   (the read-only list went; the one Plugins page holds its parts)
 *   plugin-host          ->  kernel/plugins   (the bare plugin name was "its first tab", which was that one)
 */
export const MOVED_SETTINGS_TABS: Readonly<Record<string, { readonly plugin: string; readonly id: string }>> = {
  'plugin-host/plugins': { plugin: 'kernel', id: 'plugins' },
  'plugin-host': { plugin: 'kernel', id: 'plugins' },
};

export function resolveSettingsTab<T extends SettingsTabEntry>(
  tabs: readonly T[],
  asked: string | undefined,
  askedId: string | undefined,
): SettingsTabChoice<T> {
  if (tabs.length === 0) return { kind: 'none' };
  const moved =
    asked === undefined ? undefined : MOVED_SETTINGS_TABS[askedId === undefined ? asked : `${asked}/${askedId}`];
  const tab = moved === undefined ? asked : moved.plugin;
  const tabId = moved === undefined ? askedId : moved.id;
  if (tab === undefined) return { kind: 'tab', tab: tabs[0] as T };
  const found =
    tabs.find(candidate => candidate.plugin === tab && (tabId === undefined || candidate.id === tabId)) ??
    (tabId === undefined ? tabs.find(candidate => candidate.id === tab) : undefined);
  return found === undefined
    ? { kind: 'missing', name: tabId === undefined ? tab : `${tab}/${tabId}` }
    : { kind: 'tab', tab: found };
}

/** What the Settings page needs of a tab to list it: its group is the heading it sits under. */
export interface GroupableTab extends SettingsTabEntry {
  readonly order: number;
  readonly group?: string;
}

export interface SettingsTabGroup<T extends GroupableTab> {
  readonly id: string;
  readonly label: string;
  readonly tabs: readonly T[];
}

/** The heading for a tab that names no group the shell knows (a plugin newer than this shell): listed last, never dropped. */
const OTHER_GROUP = { id: 'more', label: 'More' } as const;

/**
 * THE TABS AS TITLED GROUPS: each group the shell knows, in its order, holding its tabs in theirs (`order`, then the
 * plugin's id); a tab whose group is missing or unknown is collected last under "More" rather than lost. Empty groups
 * are not listed. The shell names no plugin: a group is whatever tab declared it.
 */
export function groupSettingsTabs<T extends GroupableTab>(tabs: readonly T[]): readonly SettingsTabGroup<T>[] {
  const byOrder = (a: T, b: T): number => a.order - b.order || a.plugin.localeCompare(b.plugin);
  const grouped = [...SETTINGS_GROUPS, OTHER_GROUP].map(group => ({
    id: group.id,
    label: group.label,
    tabs: tabs
      .filter(candidate =>
        group.id === OTHER_GROUP.id
          ? settingsGroupOf(candidate.group) === undefined
          : settingsGroupOf(candidate.group) === group.id,
      )
      .sort(byOrder),
  }));
  return grouped.filter(group => group.tabs.length > 0);
}

/** WHERE A TAB'S SETTINGS ARE KEPT: in this browser only (`device`), or on the machine for every device paired to it (`machine`, the default). */
export type SettingsScope = NonNullable<SettingsTabDecl['scope']>;

/** The words the nav's block headings and the page's scope chip share, so the two always agree. */
export const SCOPE_WORDS = {
  device: 'Only this browser',
  machine: 'This machine · every device',
} as const satisfies Record<SettingsScope, string>;

/** The device block's HEADING in the nav, in the owner's words; the per-tab chip keeps `SCOPE_WORDS.device`. */
export const DEVICE_BLOCK_HEADING = 'Just this device';

export const scopeOf = (tab: { readonly scope?: SettingsScope }): SettingsScope => tab.scope ?? 'machine';

/** The tabs split by scope, each side keeping the order it came in. */
export function splitTabsByScope<T extends { readonly scope?: SettingsScope }>(
  tabs: readonly T[],
): { readonly device: readonly T[]; readonly machine: readonly T[] } {
  return {
    device: tabs.filter(tab => scopeOf(tab) === 'device'),
    machine: tabs.filter(tab => scopeOf(tab) === 'machine'),
  };
}

/**
 * The address name of the shell's APPEARANCE page: `/d/<daemon>/settings/appearance`. Look, text size, motion and chat width
 * are about how this browser draws things, so they sit in the Appearance group, not under "This device". The shell owns it.
 */
export const APPEARANCE_TAB = 'appearance';

/** The shell's own pages, drawn in the settings list beside the plugins' tabs: the group each is listed under. */
export const SHELL_PAGES = [
  { page: APPEARANCE_TAB, label: 'Look and feel', icon: 'palette', group: 'appearance', order: 0 },
  { page: 'device', label: 'This device', icon: 'monitor', group: 'device', order: 0 },
] as const;
export type ShellPage = (typeof SHELL_PAGES)[number]['page'];

/** The address name of THIS DEVICE's own section inside a machine's Settings: `/d/<daemon>/settings/device`. The shell owns it; no plugin's tab answers to it. */
export const DEVICE_TAB = 'device';
