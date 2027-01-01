/**
 * The sign of each built-in plugin (Settings › Plugins): the icon the app already shows for that part, by plugin id. An icon
 * is TAKEN from where the app shows the part (its nav entry or its Settings tab), never chosen anew; no two parts share one.
 * A plugin with no icon here is drawn with its INITIALS (the makers, with only their names, and the small parts), and so is
 * every plugin somebody ADDED: an added plugin never carries an icon of ours, so none can pass for Vault or Warden.
 * A manifest names no icon, so no contract changes.
 */
export const PLUGIN_ICONS: Readonly<Record<string, string>> = {
  access: 'shield-check',
  accounts: 'user-round',
  agenda: 'inbox',
  board: 'columns',
  browsers: 'globe',
  connections: 'wifi',
  connector: 'plug-zap',
  conversation: 'messages',
  devices: 'smartphone',
  feed: 'sparkles',
  'git-accounts': 'key-round',
  layouts: 'layout-dashboard',
  lessons: 'graduation-cap',
  logins: 'log-in',
  onboarding: 'rocket',
  packs: 'users',
  projects: 'folder',
  pulls: 'git-pull-request',
  registry: 'share-2',
  relocate: 'arrow-left-right',
  remotes: 'server',
  'worker-access': 'code-xml',
  runtimes: 'bot',
  search: 'search',
  shells: 'monitor',
  skills: 'wand-sparkles',
  streaming: 'zap',
  terminals: 'terminal',
  tidy: 'archive',
  topics: 'layers',
  updates: 'download',
  usage: 'chart',
  vault: 'lock',
  voice: 'mic',
  warden: 'shield',
  writing: 'scroll-text',
};

/** Initials that differ from what the title gives: Codex's title is "Install Codex", its sign is "C". */
export const PLUGIN_INITIALS: Readonly<Record<string, string>> = { codex: 'C' };

/** The icon of a built-in plugin, or `undefined` (the tile then shows initials). */
export const iconOf = (id: string): string | undefined => PLUGIN_ICONS[id];
