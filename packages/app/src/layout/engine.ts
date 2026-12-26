import type { SurfaceEntry } from '../surfaces/registry.ts';
import type { InstalledViews, ResolvedLayout } from './layout.ts';
import { isRequiredPanel, requiredSays } from './required-parts.ts';
import { SHELL_ITEMS } from './slots.ts';

/**
 * THE LAYOUT ENGINE (§5.1): a layout (data) + the installed views (from the compiled manifests) → a frame plan the
 * shell draws. Pure. Which of those views may RUN on a given daemon is the client guard's question, asked at render
 * time; the plan says only where each view goes.
 */

export interface ScreenRef {
  readonly plugin: string;
  readonly id: string;
  /** The screen's path under `/d/<daemon>/` (relative) or from the root (absolute, a daemon-less screen). */
  readonly path: string;
  readonly label: string;
  readonly icon?: string;
  readonly navOrder?: number;
  /** The other plugin's place (`<plugin>.<screen>`) this one stands in for while that plugin is off (`nav.insteadOf`). */
  readonly insteadOf?: string;
  /** `none`: drawn without the shell's chrome (`ScreenDecl.chrome`). */
  readonly chrome?: 'none';
  /** `overlay`: drawn over the page the person was on, which stays mounted (`ScreenDecl.layer`). */
  readonly layer?: 'overlay';
}

export interface PanelRef {
  readonly plugin: string;
  readonly id: string;
  readonly slot: string;
  readonly order: number;
  /**
   * A panel of a plugin whose client half was FETCHED from this daemon: drawn as a sealed frame (`loading/panels.tsx`), not as
   * a compiled view. Never set by the layout engine; it comes only from the daemon's own verified plugin list.
   */
  readonly walled?: true;
}

export interface Views {
  /** By name: the qualified `plugin.id` always, and the bare `id` when no other plugin declares the same one. */
  readonly screens: ReadonlyMap<string, ScreenRef>;
  readonly panels: ReadonlyMap<string, readonly PanelRef[]>;
  readonly installed: InstalledViews;
}

export function viewsOf(surfaces: readonly SurfaceEntry[]): Views {
  const screens = new Map<string, ScreenRef>();
  const bare = new Map<string, ScreenRef[]>();
  const panels = new Map<string, PanelRef[]>();
  for (const entry of surfaces) {
    const ui = entry.manifest.ui;
    for (const screen of ui?.screens ?? []) {
      const ref: ScreenRef = {
        plugin: entry.id,
        id: screen.id,
        path: screen.path,
        label: screen.nav?.label ?? screen.title ?? entry.title,
        ...(screen.nav?.icon === undefined ? {} : { icon: screen.nav.icon }),
        ...(screen.nav === undefined ? {} : { navOrder: screen.nav.order }),
        ...(screen.nav?.insteadOf === undefined ? {} : { insteadOf: screen.nav.insteadOf }),
        ...(screen.chrome === undefined ? {} : { chrome: screen.chrome }),
        ...(screen.layer === undefined ? {} : { layer: screen.layer }),
      };
      screens.set(`${entry.id}.${screen.id}`, ref);
      bare.set(screen.id, [...(bare.get(screen.id) ?? []), ref]);
    }
    for (const panel of ui?.panels ?? []) {
      const list = panels.get(panel.slot) ?? [];
      list.push({ plugin: entry.id, id: panel.id, slot: panel.slot, order: panel.order });
      panels.set(panel.slot, list);
    }
  }
  for (const [id, refs] of bare) {
    const only = refs[0];
    if (refs.length === 1 && only !== undefined && !screens.has(id)) screens.set(id, only);
  }
  for (const list of panels.values()) list.sort((a, b) => a.order - b.order || a.plugin.localeCompare(b.plugin));
  return {
    screens,
    panels,
    installed: {
      screens: new Set(screens.keys()),
      panels: new Map([...panels].map(([slot, list]) => [slot, new Set(list.map(p => p.id))])),
    },
  };
}

/** The plugin of a place as a layout names it (`<plugin>.<screen>`). */
export const pluginOfPlace = (place: string): string => place.slice(0, place.indexOf('.'));

/**
 * Whether `screen` is a place of `daemon`: that machine has its plugin on (a `/` path is no machine's, so always), and the plugin it
 * stands in for is off there. The plan lists what ANY paired machine has; the nav and the command bar ask this for the one on screen.
 */
export const isPlaceOf = (
  screen: ScreenRef,
  daemon: string | undefined,
  offeredOn: (daemon: string | undefined, plugin: string) => boolean,
): boolean =>
  (screen.path.startsWith('/') || offeredOn(daemon, screen.plugin)) &&
  (screen.insteadOf === undefined || !offeredOn(daemon, pluginOfPlace(screen.insteadOf)));

export type NavEntry =
  | { readonly kind: 'screen'; readonly screen: ScreenRef }
  | { readonly kind: 'shell'; readonly item: (typeof SHELL_ITEMS.nav)[number] };

export type SideHolds =
  | { readonly kind: 'none' }
  | { readonly kind: 'panels' }
  | { readonly kind: 'screen'; readonly screen: ScreenRef };

export interface FramePlan {
  readonly layoutId: string;
  readonly nav: {
    readonly side: ResolvedLayout['nav']['side'];
    readonly style: ResolvedLayout['nav']['style'];
    readonly labels: ResolvedLayout['nav']['labels'];
    readonly entries: readonly NavEntry[];
  };
  readonly top: readonly string[];
  readonly side: {
    readonly show: ResolvedLayout['side']['show'];
    readonly holds: SideHolds;
    /** The edge the column sits on; a layout that names none keeps it on the right. */
    readonly at: 'left' | 'right';
  };
  readonly density: ResolvedLayout['density'];
  /** The panels a slot shows, in order. */
  panels(slot: string): readonly PanelRef[];
  /** What the layout NAMES for this slot (panel ids, in its order), or `undefined` when it names none: a named slot shows exactly its list. */
  named(slot: string): readonly string[] | undefined;
  /**
   * The name of each part the layout leaves out that no layout may ("a notice above the message box (claude-code.permission-request)").
   * The plan draws those parts regardless (`required-parts.ts`); this only names them, and Settings says it in one sentence
   * (`leftOutSays`). Empty for a layout that is whole.
   */
  readonly leftOut: readonly string[];
}

/** Whether the nav's own list (or its hidden list, which never hides Settings) already carries the way to Settings. */
const layoutNamesSettings = (nav: ResolvedLayout['nav']): boolean =>
  nav.hidden !== undefined || nav.items.includes('settings');

/** The shell item the catalog offers: Settings is a place every layout may keep, hide or move. */
const CATALOG_SHELL: readonly (typeof SHELL_ITEMS.nav)[number][] = ['settings'];

const keyOf = (entry: NavEntry): string =>
  entry.kind === 'shell' ? entry.item : `${entry.screen.plugin}.${entry.screen.id}`;

/**
 * Every place a nav can show, in the order a nav with no opinion lists them: each installed screen that declares a nav
 * entry, by its declared order, then the shell's own Settings. One entry per screen, however many names reach it.
 */
export function navCatalogEntries(views: Views): readonly NavEntry[] {
  const seen = new Set<ScreenRef>();
  const screens: ScreenRef[] = [];
  for (const screen of views.screens.values()) {
    if (screen.navOrder === undefined || seen.has(screen)) continue;
    seen.add(screen);
    screens.push(screen);
  }
  screens.sort(
    (a, b) => (a.navOrder ?? 0) - (b.navOrder ?? 0) || `${a.plugin}.${a.id}`.localeCompare(`${b.plugin}.${b.id}`),
  );
  return [
    ...screens.map((screen): NavEntry => ({ kind: 'screen', screen })),
    ...CATALOG_SHELL.map((item): NavEntry => ({ kind: 'shell', item })),
  ];
}

/**
 * The places that stand in for the one a layout names `item` (`nav.insteadOf`): they stand where it stands, so no layout has to name them
 * and a list saved before they existed still gives a machine without that plugin its own way there. Matched by NAME: where every paired
 * machine has the other plugin off, its place is not among the views at all. Which of the two is drawn is {@link isPlaceOf}'s.
 */
const standInsFor = (item: string, views: Views): readonly NavEntry[] =>
  navCatalogEntries(views).filter(entry => {
    const place = entry.kind === 'screen' ? entry.screen.insteadOf : undefined;
    return place !== undefined && (place === item || place.slice(place.indexOf('.') + 1) === item);
  });

/**
 * The nav's entries. A layout that never names `hidden` lists exactly its `items` (as layouts did before the field). One
 * that names it (even empty) gives `items` as an ORDER: those places first, then every other installed nav place by its
 * declared order, minus whatever is hidden, so a plugin installed later shows up without anyone editing the layout.
 * A name that resolves to nothing installed is skipped. Settings is never hidden: naming it in `hidden` is ignored.
 */
function navEntries(nav: ResolvedLayout['nav'], views: Views): readonly NavEntry[] {
  const shellNav: readonly string[] = SHELL_ITEMS.nav;
  const listed: NavEntry[] = [];
  const namesAgenda = nav.items.some(name => name === 'agenda' || name === 'agenda.agenda');
  for (const given of nav.items) {
    // Asks' own page IS the Inbox (it has no nav of its own): where a saved list names it, the Inbox stands once (the Agenda's page, or the
    // page without an Agenda through its stand-in), unless that list names the Agenda too, which already is it.
    const item = given === 'asks' || given === 'asks.asks' ? (namesAgenda ? undefined : 'agenda') : given;
    if (item === undefined) continue;
    if (shellNav.includes(item)) listed.push({ kind: 'shell', item: item as (typeof SHELL_ITEMS.nav)[number] });
    else {
      const screen = views.screens.get(item);
      // A screen that declares no nav (Asks' overlay page, the Board) is no entry of the nav: a saved layout or a browser override that
      // still names it would draw it twice (a second "Inbox") or with no icon.
      if (screen !== undefined && screen.navOrder !== undefined) listed.push({ kind: 'screen', screen });
      listed.push(...standInsFor(item, views));
    }
  }
  if (nav.hidden === undefined) return withSettings(listed);
  const hidden = new Set<string>();
  for (const name of nav.hidden) {
    // Settings is the way back to every other setting, so no layout can hide it.
    if (name === 'settings') continue;
    if (shellNav.includes(name)) hidden.add(name);
    else {
      const screen = views.screens.get(name);
      if (screen !== undefined) hidden.add(`${screen.plugin}.${screen.id}`);
    }
  }
  const placed = new Set<string>();
  const out: NavEntry[] = [];
  for (const entry of [...listed, ...navCatalogEntries(views)]) {
    const key = keyOf(entry);
    if (hidden.has(key) || placed.has(key)) continue;
    placed.add(key);
    out.push(entry);
  }
  return withSettings(out);
}

/** The way to Settings is never left out: a list that omits it gets it at the end, where the default layout keeps it. */
function withSettings(entries: readonly NavEntry[]): readonly NavEntry[] {
  return entries.some(entry => entry.kind === 'shell' && entry.item === 'settings')
    ? entries
    : [...entries, { kind: 'shell', item: 'settings' }];
}

/**
 * `extra` panels put into `list`, each before the first panel declared after it (by declared order, then plugin): the place a
 * slot with no opinion would have drawn it. `list` keeps its own order, so a file that reorders a slot stays reordered.
 */
export function insertInDeclaredOrder(list: readonly PanelRef[], extra: readonly PanelRef[]): readonly PanelRef[] {
  const out = [...list];
  for (const panel of extra) {
    const after = out.findIndex(
      other =>
        other.order > panel.order || (other.order === panel.order && other.plugin.localeCompare(panel.plugin) > 0),
    );
    out.splice(after < 0 ? out.length : after, 0, panel);
  }
  return out;
}

/**
 * Places the views. A slot the layout lists shows exactly those panels in that order; a slot it does not list shows
 * every panel declared for it, by declared order. Names were checked by `checkLayout` before; any that still do not
 * resolve are skipped rather than drawn broken.
 */
export function planFrame(layout: ResolvedLayout, views: Views): FramePlan {
  const entries = navEntries(layout.nav, views);
  const holds = layout.side.holds;
  const sideScreen = views.screens.get(holds);
  const side: SideHolds =
    holds === 'none'
      ? { kind: 'none' }
      : holds === 'panels'
        ? { kind: 'panels' }
        : sideScreen === undefined
          ? { kind: 'none' }
          : { kind: 'screen', screen: sideScreen };
  const chosen = new Map<string, readonly PanelRef[]>();
  const leftOut: string[] = [];
  for (const [slot, ids] of Object.entries(layout.panels)) {
    const declared = views.panels.get(slot) ?? [];
    const listed = [...new Set(ids.flatMap(id => declared.filter(panel => panel.id === id)))];
    // A part a person is waited on for is never left out: it is put back where the slot would have drawn it (required-parts.ts).
    const owed = declared.filter(panel => isRequiredPanel(slot, panel.plugin, panel.id) && !listed.includes(panel));
    for (const panel of owed) leftOut.push(requiredSays(slot, panel.plugin, panel.id));
    chosen.set(slot, insertInDeclaredOrder(listed, owed));
  }
  if (!layoutNamesSettings(layout.nav)) leftOut.push('the way to Settings');
  return {
    layoutId: layout.id,
    nav: { side: layout.nav.side, style: layout.nav.style, labels: layout.nav.labels, entries },
    top: layout.top,
    side: { show: layout.side.show, holds: side, at: layout.side.at ?? 'right' },
    density: layout.density,
    panels: slot => chosen.get(slot) ?? views.panels.get(slot) ?? [],
    named: slot => layout.panels[slot],
    leftOut: [...new Set(leftOut)],
  };
}
