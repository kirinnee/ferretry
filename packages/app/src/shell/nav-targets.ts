import { daemonHomeHref, DEVICE_SETTINGS_HREF, HOME_HREF, needsSubject, type Route } from '../router/routes.ts';
import { useRouter } from '../router/router.tsx';
import { isPlaceOf, type NavEntry } from '../layout/engine.ts';
import { useShell } from './context.tsx';
import { navIconName } from './icons.tsx';
import { useOverlayRoute } from './overlay-layers.tsx';

/**
 * WHERE EACH NAV ENTRY GOES, once: the nav bar draws these as tabs and the chat's one menu lists the same places, so a
 * destination never reads two ways. An entry with no address is one the person cannot open from here (a screen that needs
 * a subject, or one that belongs to a machine when none is on screen).
 */

export interface NavTarget {
  readonly key: string;
  readonly label: string;
  /** Where it goes, or `undefined` when it cannot be opened from here. */
  readonly to: string | undefined;
  /** Whether it is the place on screen. */
  readonly current: boolean;
  /** Its icon name (`icons.tsx`), when it declares one. */
  readonly icon: string | undefined;
  readonly entry: NavEntry;
}

/** A ferret's chat (`ferrets/:ferret/chat`) is a page of the Ferrets place even though Conversation draws it: both start at `ferrets`. */
const sameSection = (path: string, entryPath: string): boolean => {
  const first = path.split('/')[0];
  return first !== undefined && first !== '' && first === entryPath.split('/')[0];
};

/**
 * Whether a place's entry is the one lit for the page on screen. A plugin with two entries (Usage: Status and Insights) lights only
 * the one whose section the page is in; a page with no entry of its own section (a plugin's inner screen) lights its plugin's
 * entries, as before.
 */
export const screenEntryLit = (
  screen: { readonly plugin: string; readonly path: string },
  entry: { readonly screen: { readonly plugin: string; readonly path: string } },
  entries: readonly NavEntry[],
): boolean => {
  const own = entries.filter(
    candidate => candidate.kind === 'screen' && sameSection(screen.path, candidate.screen.path),
  );
  return own.length > 0
    ? own.some(candidate => candidate.kind === 'screen' && candidate.screen === entry.screen)
    : screen.plugin === entry.screen.plugin;
};

export const routeDaemon = (route: Route): string | undefined =>
  'daemon' in route && typeof route.daemon === 'string' ? route.daemon : undefined;

/** The route is a ferret's own page: the chat. */
export const isChatRoute = (route: Route): boolean => route.kind === 'screen' && route.params.ferret !== undefined;

/**
 * Whether the "Name this machine" step is drawn over the page on screen. The offer that comes BY ITSELF waits for the machine's Home:
 * over a chat it takes a third of a phone. Pressed for, it shows where the person pressed.
 */
export const showsNameStep = (
  daemons: { readonly namePending: (daemon: string) => boolean; readonly nameAsked: (daemon: string) => boolean },
  daemon: string,
  route: Route,
): boolean => daemons.namePending(daemon) && (route.kind === 'daemon-home' || daemons.nameAsked(daemon));

export function useNavTargets(daemon: string | undefined): readonly NavTarget[] {
  const { plan, routes, offeredOn } = useShell();
  const router = useRouter();
  // An overlay open over the page is what is on screen: its place is the marked one, as when it was a page of its own.
  const route = useOverlayRoute() ?? router.route;
  const href = (entry: NavEntry): string | undefined => {
    if (entry.kind === 'shell') {
      if (entry.item === 'settings')
        return daemon === undefined ? DEVICE_SETTINGS_HREF : `${daemonHomeHref(daemon)}/settings`;
      return HOME_HREF;
    }
    const { screen } = entry;
    if (needsSubject(screen.path)) return undefined; // a screen that needs a subject is not a nav destination
    if (screen.path.startsWith('/')) return routes.href(screen, {});
    return daemon === undefined ? undefined : routes.href(screen, {}, daemon);
  };
  // The entry whose page is on screen: a plugin's entry for any screen of that plugin (the ferret page is Ferrets'), Settings for either settings page, Daemons for Home and a machine's home.
  const onScreen = (entry: NavEntry): boolean =>
    entry.kind === 'screen'
      ? route.kind === 'screen' && screenEntryLit(route.screen, entry, plan.nav.entries)
      : entry.item === 'settings'
        ? route.kind === 'device-settings' || route.kind === 'daemon-settings'
        : route.kind === 'home' || route.kind === 'daemon-home';
  // A machine's own places leave out what THAT machine has turned off (the plan lists what any paired machine has on); a device-wide place (a `/` path) is not any one machine's.
  const offered = (entry: NavEntry): boolean => entry.kind !== 'screen' || isPlaceOf(entry.screen, daemon, offeredOn);
  return plan.nav.entries.filter(offered).map(entry => ({
    key: entry.kind === 'screen' ? `${entry.screen.plugin}.${entry.screen.id}` : entry.item,
    label: entry.kind === 'screen' ? entry.screen.label : entry.item === 'settings' ? 'Settings' : 'Daemons',
    to: href(entry),
    current: onScreen(entry),
    entry,
    icon: navIconName(entry),
  }));
}
