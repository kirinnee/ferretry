import { createContext, Suspense, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import type { DevicePanelSlot, NavBadge, RegisteredDevicePanel } from '../connect/provides.ts';
import { useRuntimeVersion, useShell, WithoutShell } from './context.tsx';
import { identityOf, WithPluginIdentity } from './plugin-identity.tsx';
import type { ShellRuntime } from './runtime.ts';
import { ViewBoundary } from './views.tsx';
import { WithViewPlace } from './view-place.tsx';

/**
 * DEVICE-LEVEL PANELS AND NAV COUNTS (shell contract S4). A `device.settings` panel (Settings › Appearance) and a `nav`
 * panel (Needs you, under the nav entries) belong to THIS device, not to one machine: each is drawn ONCE, with no daemon
 * and no client, under `WithoutShell`, inside its plugin identity (`place: 'device-panel'`, with `reach`). A panel that
 * needs machines lists them with `useEveryDaemon`, one row per machine, each row writing only through its own client — so
 * a write can never go to "whichever machine is selected", and the nav can never show one machine's blocked or paused line.
 *
 * A `nav` panel is drawn in the left or right nav of every style (the compact built-in layout is a rail, so a
 * column-only rule would never draw it) and is told which FORM it is drawn in (`useNavForm`), so it can draw compact dots in a rail and
 * its full group in a column. It is never drawn on the phone bar.
 */

/** The form a nav panel is drawn in: the full column, or the narrow rail. */
export type NavForm = 'column' | 'rail';

const NavFormContext = createContext<NavForm>('column');

/**
 * THE FORM THIS NAV PANEL IS DRAWN IN (S4): `'rail'` when the layout's nav style is a rail, else `'column'`. A panel
 * drawn anywhere else (a Settings page, a plugin's own harness) reads `'column'`.
 */
export function useNavForm(): NavForm {
  return useContext(NavFormContext);
}

/**
 * The `device.settings` panels that are about how things are DRAWN, so they sit on the Appearance page and not under
 * "This device" (`<plugin>.<panel>`). One list, so the two pages can never both draw, or both skip, a panel.
 */
export const APPEARANCE_PANELS: ReadonlySet<string> = new Set([
  'conversation.chat-width',
  'conversation.message-marks',
]);

/**
 * The panels the layout places in a device-level slot, in the layout's order, each in its own box. `only` / `except` keep
 * (or leave out) the named `<plugin>.<panel>` ones: how a slot is shared between two Settings pages.
 */
export function DevicePanels({
  slot,
  form = 'column',
  only,
  except,
}: {
  readonly slot: DevicePanelSlot;
  readonly form?: NavForm;
  readonly only?: ReadonlySet<string>;
  readonly except?: ReadonlySet<string>;
}) {
  const { runtime, plan } = useShell();
  useRuntimeVersion(runtime);
  const drawn = plan.panels(slot).flatMap(panel => {
    const name = `${panel.plugin}.${panel.id}`;
    if ((only !== undefined && !only.has(name)) || except?.has(name) === true) return [];
    const entry = runtime.devicePanel(slot, panel.plugin, panel.id);
    return entry === undefined ? [] : [entry];
  });
  if (drawn.length === 0) return null;
  return (
    <div className="fy-slot fy-slot--device" data-device-slot={slot}>
      {drawn.map(entry => (
        <div key={`${entry.plugin}.${entry.id}`} className="fy-panel" data-panel={`${entry.plugin}.${entry.id}`}>
          <NavFormContext.Provider value={form}>
            <DevicePanel runtime={runtime} entry={entry} />
          </NavFormContext.Provider>
        </div>
      ))}
    </div>
  );
}

function DevicePanel({ runtime, entry }: { readonly runtime: ShellRuntime; readonly entry: RegisteredDevicePanel }) {
  const identity = useMemo(() => identityOf(runtime, entry.plugin, 'device-panel'), [runtime, entry.plugin]);
  const View = entry.view;
  return (
    <ViewBoundary title={runtime.titleOf(entry.plugin)}>
      <WithPluginIdentity identity={identity}>
        {/* No machine's place, whatever frame a later page wraps this in: a device panel is no machine's. */}
        <WithViewPlace place={null}>
          <WithoutShell>
            <Suspense fallback={null}>
              <View />
            </Suspense>
          </WithoutShell>
        </WithViewPlace>
      </WithPluginIdentity>
    </ViewBoundary>
  );
}

/** The most a pill shows before it says "99+": it never widens its entry. */
const BADGE_CAP = 99;

const countOf = (badge: NavBadge): number => {
  try {
    const n = badge.count();
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
};

/** Whether a machine's share is only a floor; a provider that throws or says nothing is exact. */
const partialOf = (badge: NavBadge): boolean => {
  try {
    return badge.partial?.() === true;
  } catch {
    return false;
  }
};

const subscribeTo = (badge: NavBadge, changed: () => void): (() => void) => {
  try {
    return badge.subscribe(changed);
  } catch {
    return () => {};
  }
};

/**
 * The count on a nav entry, SUMMED across every machine where the plugin is allowed (MA5). It re-reads when the runtime
 * changes (a machine comes, goes, locks or is blocked) and when any machine's provider says it changed; a sum of 0 draws
 * nothing. The pill is decoration; a screen reader hears "N open <entry> items".
 */
export function NavCount({
  plugin,
  screen,
  label,
}: {
  readonly plugin: string;
  readonly screen: string;
  readonly label: string;
}) {
  const { runtime } = useShell();
  const version = useRuntimeVersion(runtime);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` re-reads the providers when a machine comes or goes.
  const subscribe = useCallback(
    (changed: () => void) => {
      const offs = runtime.navBadges(plugin, screen).map(badge => subscribeTo(badge, changed));
      return () => {
        for (const off of offs) off();
      };
    },
    [runtime, plugin, screen, version],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` re-reads the providers when a machine comes or goes.
  const read = useCallback(() => {
    const badges = runtime.navBadges(plugin, screen);
    const sum = badges.reduce((n, badge) => n + countOf(badge), 0);
    // A floor from any machine makes the sum a floor too: 5+ is never drawn as a wrong exact 5. One primitive, so a change in
    // either re-draws.
    return badges.some(badge => partialOf(badge)) ? `${sum}+` : `${sum}`;
  }, [runtime, plugin, screen, version]);
  const reading = useSyncExternalStore(subscribe, read, read);
  const floor = reading.endsWith('+');
  const total = Number.parseInt(reading, 10);
  if (total === 0) return null;
  return (
    <span className="fy-nav__badge" data-count={total}>
      <span aria-hidden="true">{total > BADGE_CAP ? `${BADGE_CAP}+` : floor ? `${total}+` : total}</span>
      <span className="sr-only">{`${total}${floor ? ' or more' : ''} open ${label} ${total === 1 && !floor ? 'item' : 'items'}`}</span>
    </span>
  );
}
