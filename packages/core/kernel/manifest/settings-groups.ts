/**
 * THE GROUPS A DAEMON'S SETTINGS PAGE IS DRAWN IN: six, so the list stays short. A person looks for a setting by what
 * it is FOR (owner, 2026-12-10: "split by what it is, not too much"):
 *
 *   Appearance      how it looks and reads: look, layout, conversation width
 *   Audio           what it hears and says: dictation, voice mode, reply voice, clean-up, and the models behind them
 *   Speed-up keys   the optional provider keys that make voice faster (kept apart: they are keys, not voice settings)
 *   This device     only what is about THIS browser: notifications, links, connection, install
 *   Agents and tools  what the agents run on and with: logins, runtimes, supervision, MCP, skills
 *   This machine    what the daemon itself holds: name, secrets, who may reach it, health, updates
 *
 * A plugin names its tab's group on the tab (`settingsTab('warden', { group: 'supervision', … })`), so the shell never
 * names a plugin: it knows only these headings and their order. The older, finer ids a tab may still name are
 * ALIASES of one of the six (`SETTINGS_GROUP_ALIASES`), so no tab is dropped. A tab that names none is listed last,
 * under "More".
 */
export const SETTINGS_GROUPS = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'audio', label: 'Audio' },
  { id: 'speedups', label: 'Speed-up keys' },
  { id: 'device', label: 'This device' },
  { id: 'agents', label: 'Agents and tools' },
  { id: 'machine', label: 'This machine' },
] as const;

/** The finer ids older tabs name, each filed under the group it now sits in. */
export const SETTINGS_GROUP_ALIASES = {
  general: 'machine',
  behaviour: 'appearance',
  supervision: 'agents',
  'agent-settings': 'agents',
  tools: 'agents',
  sites: 'machine',
  'devices-access': 'machine',
  health: 'machine',
  advanced: 'machine',
  about: 'machine',
} as const satisfies Record<string, (typeof SETTINGS_GROUPS)[number]['id']>;

export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]['id'] | keyof typeof SETTINGS_GROUP_ALIASES;

/** The group a tab's declared id files it under; an id nothing knows is `undefined` (the caller lists it under "More"). */
export function settingsGroupOf(id: string | undefined): (typeof SETTINGS_GROUPS)[number]['id'] | undefined {
  if (id === undefined) return undefined;
  if (SETTINGS_GROUPS.some(group => group.id === id)) return id as (typeof SETTINGS_GROUPS)[number]['id'];
  return (SETTINGS_GROUP_ALIASES as Record<string, (typeof SETTINGS_GROUPS)[number]['id']>)[id];
}
