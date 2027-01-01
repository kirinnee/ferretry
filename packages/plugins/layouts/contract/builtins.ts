/**
 * The layouts and themes this plugin ships (§5.3). The same values as `layouts/*.yaml` and `themes/*.yaml`, which the
 * manifest names for the app and for catalogs; a unit test holds the two together. The daemon half has no file to
 * read them from, so it serves these.
 */
import { type Layout, LayoutSchema, ThemeSchema } from './wire.ts';

/** The built-in default (design §5.3). With Layouts off, the app shell uses its own copy of the same layout. */
export const DEFAULT_LAYOUT = LayoutSchema.parse({
  id: 'default',
  // r11 S1: the places are docked at the foot of the side bar as icons (a phone's drawer too: no bottom bar). Continuing a past
  // conversation is part of New ferret (O8-12), so there is no Conversations place.
  nav: {
    side: 'left',
    style: 'dock',
    labels: 'icons',
    items: ['ferrets', 'agenda', 'projects', 'status', 'insights', 'settings'],
  },
  side: { show: 'wide-only', holds: 'ferrets', at: 'left' },
  top: ['daemon-picker', 'search'],
  'composer.tools': ['attachments', 'dictation', 'voice-mode-button', 'runtime-picker', 'composer-quota'],
  // Every panel a plugin declares for the ferret's side pane: a slot a layout lists draws exactly what it lists, so an
  // omitted panel is never drawn (`default-side-panels.test.ts` reads the real manifests and fails on a missing one).
  panels: {
    'ferret.side': [
      'topic',
      'ferret-agenda',
      'rules',
      'queue',
      'cards-of-ferret',
      'project-side',
      'loops',
      'terminals',
      'console',
      'processes',
      'browser',
      'phones',
      'files',
      'ferret-warden',
      'mcp-servers',
      'pack',
      'skills',
      'instructions',
      'ferret-info',
      'ferret-runtime',
      'usage',
      'context',
      'time',
      'insights',
    ],
  },
  density: 'comfortable',
});

/** A denser layout: `fy layout use compact`. */
export const COMPACT_LAYOUT = LayoutSchema.parse({
  id: 'compact',
  nav: {
    side: 'left',
    style: 'rail',
    items: ['ferrets', 'agenda', 'projects', 'status', 'insights', 'settings'],
  },
  side: { show: 'never', holds: 'panels' },
  top: ['daemon-picker', 'search'],
  'composer.tools': ['attachments', 'dictation', 'voice-mode-button', 'runtime-picker', 'composer-quota'],
  panels: { 'ferret.side': ['queue', 'ferret-info', 'ferret-runtime'] },
  density: 'compact',
});

const SIDE = 'ferret.side';

/** Where a layout says which of {@link LATER_SIDE_PANELS} a person switched off: a slot nobody draws, so a layout needs no field of its own for it. */
export const SIDE_OFF = 'ferret.side-off';

/**
 * THE TABS OF A FERRET'S SIDE PANE THAT ARE YOUNGER THAN A PERSON'S OWN LIST CAN BE: a list written before them leaves them out without anyone having
 * chosen so. They stand at "+" whether or not the list names them; only `ferret.side-off`, by their qualified name, takes one away. A new
 * panel joins here with the release that brings it.
 */
export const LATER_SIDE_PANELS: readonly { readonly plugin: string; readonly id: string }[] = [
  { plugin: 'asks', id: 'rules' },
];

/** The most names a layout's own list takes ({@link LayoutSchema}). One that is full gets no later panel by itself, for its next save would be refused. */
const LIST_MAX = 24;

/** `layout` with each later side panel its own list leaves out, where the default layout has it. A layout with no list shows every panel already. */
export function withLaterPanels(layout: Layout): Layout {
  const list = layout.panels[SIDE];
  if (list === undefined) return layout;
  const off = layout.panels[SIDE_OFF] ?? [];
  const order = DEFAULT_LAYOUT.panels[SIDE] ?? [];
  const names = LATER_SIDE_PANELS.filter(
    ({ plugin, id }) => !off.includes(`${plugin}.${id}`) && !list.includes(id) && !list.includes(`${plugin}.${id}`),
  ).reduce<readonly string[]>((held, { id }) => {
    if (held.length >= LIST_MAX) return held;
    const after = order.slice(order.indexOf(id) + 1);
    const at = held.findIndex(name => after.includes(name));
    return at < 0 ? [...held, id] : held.toSpliced(at, 0, id);
  }, list);
  return names === list ? layout : { ...layout, panels: { ...layout.panels, [SIDE]: [...names] } };
}

/** The stock theme names no style, palette or `base`: this device's own axes apply and no token is laid over them. */
export const DEFAULT_THEME = ThemeSchema.parse({ id: 'default', label: 'Default' });

export const BUILT_IN_LAYOUTS: readonly (typeof DEFAULT_LAYOUT)[] = [DEFAULT_LAYOUT, COMPACT_LAYOUT];
export const BUILT_IN_THEMES: readonly (typeof DEFAULT_THEME)[] = [DEFAULT_THEME];
