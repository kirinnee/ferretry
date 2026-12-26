import { daemonTitle } from '../daemons/daemon-list.ts';
import { useSetupHolder } from './banner-queue.ts';
import { distinctDaemonName } from '../daemons/machine-names.ts';
import { daemonHomeHref, daemonSettingsHref, DEVICE_SETTINGS_HREF, HOME_HREF } from '../router/routes.ts';
import { destinationPath, useRouter } from '../router/router.tsx';
import { useScreenHref } from '../router/screen-href.ts';
import { HomePage } from '../home/home-page.tsx';
import { useRuntimeVersion, useShell } from './context.tsx';
import { firstRunEntry, PAIR_SCREEN } from './first-run.ts';
import { useAskBeforeLeaving } from '../compose/unsaved-guard.tsx';
import { AppearanceSettingsBody, DeviceSettingsBody } from './device-settings-page.tsx';
import { Link } from './link.tsx';
import { computerStateOf, livingOther, stateWords } from './dead-computer.tsx';
import { SettingsNav } from './settings-nav.tsx';
import { SettingsLines, settingsViewOf, useReopenedPage } from './settings-back.tsx';
import { PanelTitleContext } from '../compose/panel-title.ts';
import {
  APPEARANCE_TAB,
  DEVICE_TAB,
  resolveSettingsTab,
  SCOPE_WORDS,
  SHELL_PAGES,
  scopeOf,
  type ShellPage,
} from './settings-tab.ts';
import { Loading } from '../ui/loading.tsx';
import { ResizeHandle } from '../ui/resize-handle.tsx';
import { PluginView, ShellLine } from './views.tsx';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useListStacked } from './use-list-stacked.ts';

export { Link };
export { DeviceSettingsPage } from './device-settings-page.tsx';

/**
 * Home: every paired daemon, grouped by machine (§5.1). With a selected, still-paired daemon the app OPENS that machine
 * (`firstRunEntry`'s `fleet` answer, replacing this entry so Back does not return to a list the person skipped); with
 * pairings but no valid selection the list stays (the `picker` answer: never guess which machine they meant). With none
 * paired, FIRST RUN: the person goes to Access's daemon-less `/pair` screen, which is the Connect page (replacing this entry,
 * so Back does not return to an empty home) — the shell draws no setup steps of its own. If no Access is installed there is
 * nowhere to send them, so the plain sentence stays.
 */
export function DaemonListPage() {
  const { runtime, views, routes } = useShell();
  const router = useRouter();
  useRuntimeVersion(runtime);
  const groups = runtime.daemons.groups();
  const snapshot = runtime.daemons.snapshot();
  const entry = firstRunEntry({
    pairedDaemonIds: snapshot.daemons.map(paired => paired.daemon),
    selectedDaemonId: snapshot.selected,
    setupJourney: false,
  });
  const pair = views.screens.get(PAIR_SCREEN);
  // WHEN THE APP IS OPENED (no entry behind this one: a fresh tab, a deep link, a first entry), a paired device with a
  // real selection goes straight to that machine. Reaching the list on purpose ("All daemons", the picker) pushes an
  // entry on top of another, so it is never bounced away from the list it asked for.
  const opened = router.previousPath === undefined;
  // THE START COMPUTER IS DEAD: with a living one beside it the app opens that one; with only dead ones it shows the list (state and
  // Remove on every row) instead of opening a page that can only wait. A single computer is still opened: its page says what is wrong.
  // Dead means said so (silent past the grace, refused, replaced); a computer still connecting is not.
  const startDead =
    entry.kind === 'fleet' && ['silent', 'refused', 'replaced'].includes(computerStateOf(runtime, entry.daemonId).kind);
  const living = entry.kind === 'fleet' && startDead ? livingOther(runtime, entry.daemonId) : undefined;
  const crowdedStart = startDead && living === undefined && snapshot.daemons.length > 1;
  const sendTo =
    entry.kind === 'fleet'
      ? opened && !crowdedStart
        ? daemonHomeHref(living?.daemon ?? entry.daemonId)
        : undefined
      : entry.kind === 'onboarding' && pair !== undefined
        ? routes.href(pair, {})
        : undefined;
  useEffect(() => {
    if (sendTo !== undefined) router.navigate(sendTo, { replace: true });
  }, [sendTo, router]);
  if (sendTo !== undefined)
    return (
      <Loading
        className="fy-loading--fill"
        kind="page"
        label={entry.kind === 'fleet' ? 'Opening your machine…' : 'Opening setup…'}
      />
    );
  if (groups.length === 0) {
    return (
      <section className="fy-page">
        <h1>No daemons yet</h1>
        <ShellLine>
          Pair this device with a daemon: run `fy pair` on that machine and open the link it prints here.
        </ShellLine>
      </section>
    );
  }
  return (
    <section className="fy-page">
      <h1>Daemons</h1>
      {groups.map(group => (
        <div key={group.machine} className="fy-machine">
          <h2>{group.machine}</h2>
          <ul>
            {group.daemons.map(daemon => (
              <li key={daemon.daemon}>
                <Link to={daemonHomeHref(daemon.daemon)}>{distinctDaemonName(daemon, snapshot.daemons)}</Link>
                {' · '}
                <span data-state-words="">{stateWords(computerStateOf(runtime, daemon.daemon), Date.now())}</span>
                {' · '}
                <Link to={daemonSettingsHref(daemon.daemon)}>Settings</Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {/* Access's own list: addresses, the selected tick, Forget on each, and Pair another daemon. */}
      {pair === undefined ? null : (
        <p>
          <Link to={routes.href(pair, {})}>Pair another daemon, or forget one</Link>
        </p>
      )}
    </section>
  );
}

/** A daemon's own page: its status panels (`daemon.status`), or the full-screen sentence. */
export function DaemonHomePage({ daemon }: { readonly daemon: string }) {
  const { runtime } = useShell();
  const router = useRouter();
  const screenHref = useScreenHref();
  useRuntimeVersion(runtime);
  // While first-run setup holds the page, only the panel that holds it (the setup rail) is drawn: everything else waits.
  const holder = useSetupHolder(daemon);
  const paired = runtime.daemons.get(daemon);
  if (paired === undefined) return <ShellLine>This device is not paired with that daemon.</ShellLine>;
  const compose = screenHref(daemon, 'ferrets', 'new-ferret');
  return (
    <section className="fy-page">
      <HomePage
        daemon={daemon}
        title={daemonTitle(paired)}
        {...(holder === undefined ? {} : { holder })}
        {...(compose === undefined ? {} : { newFerret: () => router.navigate(compose) })}
      />
    </section>
  );
}

/**
 * The phone's way back from a settings panel to the list. The list is the entry just behind the panel when the person came
 * through it, so that is Back (the history goes back; it does not grow); a deep link into a panel has no list behind it, so
 * the list REPLACES the panel. Either way a browser Back from the list never returns to the panel just left.
 */
function SettingsBackLink({ to, children }: { readonly to: string; readonly children: ReactNode }) {
  const router = useRouter();
  const leave = useAskBeforeLeaving();
  const onClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    // Back drops whatever is typed and unsaved, so it asks first (the shared guard; nothing here knows which forms exist).
    leave(() => {
      if (router.previousPath === destinationPath(to)) router.back(to);
      else router.navigate(to, { replace: true });
    });
  };
  return (
    <a href={to} onClick={onClick} className="fy-settings-back" aria-label="Back to Settings">
      ‹ {children}
    </a>
  );
}

/**
 * Draws its children in the phone title bar's back slot (`PhoneTitleBar`, `data-slot="phone-title-back"`), where the page's own words
 * are for the bar: J14. The slot is found after the bar has drawn it; until then (and where there is no bar) nothing is drawn.
 */
function InTitleBar({ children }: { readonly children: ReactNode }) {
  const [slot, setSlot] = useState<Element | null>(null);
  useLayoutEffect(() => {
    setSlot(document.querySelector('[data-slot="phone-title-back"]'));
  }, []);
  return slot === null ? null : createPortal(children, slot);
}

/**
 * A daemon's settings: one tab per plugin, saved on that daemon (§5.2). Laid out as v4's Settings was: a machine header
 * (its name, whether it answers, and that these settings belong to THAT machine), the titled groups as a compact list
 * BESIDE the panel on a wide screen, the panel always at its own top. On a phone the list is a page of its own and a tab
 * opens full-screen with a way back (`shell.css` shows one or the other from `data-settings-open`).
 */
export function DaemonSettingsPage({
  daemon,
  tab,
  tabId,
}: {
  readonly daemon: string;
  readonly tab?: string;
  readonly tabId?: string;
}) {
  const { runtime, scroll, viewport } = useShell();
  const { entryKey } = useRouter();
  useRuntimeVersion(runtime);
  const paired = runtime.daemons.get(daemon);
  const online = runtime.online(daemon);
  const tabs = runtime
    .listedSurfaces(daemon)
    .flatMap(entry => (entry.manifest.ui?.settings ?? []).map(setting => ({ plugin: entry.id, ...setting })));
  tabs.sort((a, b) => a.order - b.order || a.plugin.localeCompare(b.plugin));
  // A tab is found by its plugin AND its own id; a plugin's first tab is what `settings/<plugin>` names, a bare tab id
  // names that tab, and a name nothing answers to is said so (never the first tab in its place).
  // The list leaves out a plugin this machine has turned off, but a tab the address NAMES that is compiled still opens, and
  // the plugin's own off guard says so ("Agenda is off; turn on work"), as for a deep link to a page: never "does not exist".
  const listed = resolveSettingsTab(tabs, tab, tabId);
  const choice =
    tab === undefined || listed.kind === 'tab'
      ? listed
      : resolveSettingsTab(
          runtime.surfaces
            .filter(entry => !runtime.uiHidden(daemon, entry.id))
            .flatMap(entry => (entry.manifest.ui?.settings ?? []).map(setting => ({ plugin: entry.id, ...setting }))),
          tab,
          tabId,
        );
  // A phone's bare /settings is the LIST and nothing else: no tab is marked and none is mounted behind it (a wide screen
  // opens the first tab beside the list, so it keeps one).
  const listOnly = viewport === 'phone' && tab === undefined;
  // The shell's own pages (Look and feel, This device) are not a plugin's: one takes the panel when the address names it.
  const shellPage: ShellPage | undefined =
    tabId !== undefined ? undefined : tab === DEVICE_TAB ? 'device' : tab === APPEARANCE_TAB ? 'appearance' : undefined;
  const shellEntry = SHELL_PAGES.find(entry => entry.page === shellPage);
  const active = choice.kind === 'tab' && !listOnly && shellPage === undefined ? choice.tab : undefined;
  // A machine page of an away machine: the shell's one line stands over it and no loader turns under the line (`shell.css`), once it has been away a moment: a machine still being connected to is not away yet.
  const back = useReopenedPage(daemon, active, online);
  const { away } = back;
  // A tab the address NAMES (a click on its link, or a deep link) takes focus (a screen reader says its name) and the
  // page opens at ITS TOP: the panel sits beside the list now, so there is nothing to scroll past. A bare /settings
  // steals no focus, and a Back/Forward/reload whose scroll was saved is the scroll memory's to put back.
  const pageRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLElement>(null);
  const listStacked = useListStacked(settingsRef);
  const named =
    shellPage !== undefined
      ? shellPage
      : tab === undefined
        ? undefined
        : active === undefined
          ? undefined
          : `${active.plugin}/${active.id}`;
  useEffect(() => {
    const page = pageRef.current;
    if (named === undefined || page === null || scroll.page(entryKey) !== null) return;
    page.focus({ preventScroll: true });
    for (let node = page.parentElement; node !== null; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow === 'auto' || overflow === 'scroll') node.scrollTop = 0;
    }
  }, [named, entryKey, scroll]);
  return (
    <section
      ref={settingsRef}
      className="fy-page fy-settings"
      data-settings-open={named === undefined ? 'list' : 'panel'}
      data-list-stacked={listStacked ? '' : undefined}
    >
      <header className="fy-settings-head">
        {/* A phone's way back from a panel to the list of them: J14, it stands IN THE TITLE BAR ("‹ Logins"), where the bar's own name was.
            Wherever the list is beside the panel there is no way back to draw. */}
        {named === undefined || viewport !== 'phone' ? null : (
          <InTitleBar>
            <SettingsBackLink to={daemonSettingsHref(daemon)}>
              {shellEntry !== undefined ? shellEntry.label : choice.kind === 'tab' ? choice.tab.label : 'Settings'}
            </SettingsBackLink>
          </InTitleBar>
        )}
        <h1>Settings</h1>
        {paired === undefined ? null : (
          <p className="fy-settings-machine">
            <span className="fy-settings-machine__name">{daemonTitle(paired)}</span>
            <span className="fy-settings-machine__state" data-online={online ? 'true' : 'false'}>
              {online ? 'Online' : 'Offline'}
            </span>
            {active === undefined || active.scopeChip === false ? null : (
              <span className="fy-settings-machine__scope" data-scope={scopeOf(active)}>
                {SCOPE_WORDS[scopeOf(active)]}
              </span>
            )}
          </p>
        )}
      </header>
      <div className="fy-settings-body">
        <SettingsNav
          daemon={daemon}
          machine={paired === undefined ? 'This machine' : daemonTitle(paired)}
          tabs={tabs}
          active={active}
          shellActive={shellPage}
          named={named !== undefined}
        />
        {viewport === 'phone' ? null : <ResizeHandle panel="settings-nav" edge="end" label="settings list" />}
        {shellEntry !== undefined ? (
          <section ref={pageRef} className="fy-settings-page" aria-label={shellEntry.label} tabIndex={-1}>
            <h2 className="fy-settings-title">{shellEntry.label}</h2>
            {shellEntry.page === 'device' ? <DeviceSettingsBody /> : <AppearanceSettingsBody />}
          </section>
        ) : choice.kind === 'none' ? (
          <ShellLine>No plugin on this daemon has settings.</ShellLine>
        ) : choice.kind === 'missing' ? (
          <ShellLine>{`There is no settings tab called "${choice.name}" on this daemon. Pick one from the list.`}</ShellLine>
        ) : listOnly ? null : (
          <section
            ref={pageRef}
            className="fy-settings-page"
            aria-label={choice.tab.label}
            tabIndex={-1}
            data-machine-offline={away ? '' : undefined}
            {...back.touch}
          >
            {/* The shell owns the panel's heading, for EVERY tab at EVERY width: one h2 from the tab's own label (a tab draws none). */}
            <h2 className="fy-settings-title">{choice.tab.label}</h2>
            <SettingsLines paired={paired} away={away} back={back} retry={() => runtime.retryReads()} />
            <PanelTitleContext.Provider value={choice.tab.label}>
              <PluginView key={back.round} {...settingsViewOf(daemon, choice.tab)} />
            </PanelTitleContext.Provider>
          </section>
        )}
      </div>
    </section>
  );
}

export function NotFoundPage() {
  return (
    <section className="fy-page">
      <ShellLine>Nothing is here. </ShellLine>
      <Link to={HOME_HREF}>All daemons</Link> · <Link to={DEVICE_SETTINGS_HREF}>This device</Link>
    </section>
  );
}
