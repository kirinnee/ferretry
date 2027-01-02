import { PluginLayoutHost } from '../hooks/layout-host.tsx';
import { OverlayLayer } from '../hooks/overlay-layer.tsx';
import { BackgroundViews } from './background.tsx';
import { NotCountedNotices } from '../notices/not-counted.tsx';
import { DeviceViews } from './device-views.tsx';
import { PhoneTitleBar } from './phone-title-bar.tsx';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isPlaceOf } from '../layout/engine.ts';
import { DEFAULT_LAYOUT } from '../layout/layout.ts';
import { CommandBar } from '../ui/command-bar.tsx';
import { useAppViewport } from '../ui/hooks/use-app-viewport.ts';
import { buildPluginCommandSources, deviceLayoutSource, placeSource, settingsSource } from './command-sources.ts';
import { useScreenHref } from '../router/screen-href.ts';
import { ChatMenu } from './chat-menu.tsx';
import { BottomNav } from './drawer-nav.tsx';
import { Drawer, useDrawerShortcut } from './drawer.tsx';
import { useFindShortcut } from './drawer-find.tsx';
import { roomUnderLines } from './room-under-lines.ts';
import { RightSide } from './side-column.tsx';
import { isChatRoute, routeDaemon, showsNameStep } from './nav-targets.ts';
import type { Route } from '../router/routes.ts';
import { OverlayFrame, UnderPage, useLayers } from './overlay-layers.tsx';
import { useRouter } from '../router/router.tsx';
import { UnsavedChangesGuard, useAskBeforeLeaving } from '../compose/unsaved-guard.tsx';
import { LaunchLinks } from './launch-link-taps.tsx';
import { InAppLinks } from './in-app-links.tsx';
import { useRuntimeVersion, useShell } from './context.tsx';
import { DaemonHomePage, DaemonListPage, DaemonSettingsPage, DeviceSettingsPage, NotFoundPage } from './pages.tsx';
import { PageScrollRegion } from '../scroll/page-scroll-region.tsx';
import { FrameRootContext } from './frame-root.tsx';
import { NameThisMachine } from './name-machine.tsx';
import { distinctDaemonName } from '../daemons/machine-names.ts';
import { PageLines } from '../ui/page-lines.tsx';
import { DeadComputerBar } from './dead-computer.tsx';
import { PasskeyMount } from './passkey-mount.tsx';
import { QuoteSelection } from '../shared/quote-selection.tsx';
import { MachineStopPage } from './machine-stop-page.tsx';
import { stopOf } from './machine-stop.ts';
import { MachineOfflineLine, openedAwayWords } from './settings-offline-line.tsx';
import { useDrawerHoldsPage } from './side-column.tsx';
import { ScreenView } from './views.tsx';

/**
 * THE FRAME (§5.2): the shell's slots, placed by the layout: the left drawer (find, destinations, the list slot; an overlay on a phone) and, on a phone, the `bottom` bar; `main` (one screen at a time, by the router), `side` (wide screens, when the layout asks). Nothing
 * in the frame is a feature: every entry is a plugin's screen, or one of the shell's own items.
 */

function Main({ route, navDaemon }: { readonly route: Route; readonly navDaemon: string | undefined }) {
  // The wide drawer already lists the ferrets: on this page (the Ferrets page) the same address shows the computer's Home instead of a second list.
  const inTheDrawer = useDrawerHoldsPage(route, navDaemon);
  switch (route.kind) {
    case 'home':
      return <DaemonListPage />;
    case 'device-settings':
      return <DeviceSettingsPage />;
    case 'daemon-home':
      return <DaemonHomePage daemon={route.daemon} />;
    case 'daemon-settings':
      return (
        <DaemonSettingsPage
          daemon={route.daemon}
          {...(route.tab === undefined ? {} : { tab: route.tab })}
          {...(route.tabId === undefined ? {} : { tabId: route.tabId })}
        />
      );
    case 'screen':
      if (inTheDrawer && route.daemon !== undefined) return <DaemonHomePage daemon={route.daemon} />;
      return <ScreenView daemon={route.daemon} screen={route.screen} params={route.params} />;
    case 'not-found':
      return <NotFoundPage />;
  }
}

/** The command bar with the shell's own sources (places, this device's layout commands) and the plugins' entries. */
function ShellCommandBar(props: {
  readonly daemon: string | undefined;
  readonly open: boolean;
  readonly focusSignal: number;
  readonly onClose: () => void;
}) {
  const { runtime, views, routes, owner, layouts, offeredOn } = useShell();
  const router = useRouter();
  const leave = useAskBeforeLeaving();
  const { route } = router;
  // The ferret whose page this is, for the entries that are about "this ferret" (Board's, S-0449).
  const ferret = route.kind === 'screen' ? route.params.ferret : undefined;
  // `useScreenHref` answers a fresh function every render with the same answers; the sources read the latest one.
  const screenHrefOf = useScreenHref();
  const screenHrefRef = useRef(screenHrefOf);
  screenHrefRef.current = screenHrefOf;
  // The bar follows which plugins the machine allows: opened right after a page loads, it is open BEFORE the machine has
  // said which plugins are on, and sources built then would have no plugin to ask and never be built again.
  useRuntimeVersion(runtime);
  const allowed =
    props.daemon === undefined
      ? ''
      : runtime.surfaces.map(entry => runtime.standing(props.daemon as string, entry.id).state).join(',');
  const daemons = runtime.daemons.snapshot().daemons;
  // A plugin source that was waiting on its daemon asks for a new listing by bumping this.
  const [answers, setAnswers] = useState(0);
  const changed = useCallback(() => setAnswers(current => current + 1), []);
  const daemon = props.daemon;
  // Built once per daemon and plugin set (a source holds what its daemon last answered), and only while the bar is open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `allowed` rebuilds the sources when a plugin becomes allowed.
  const pluginSources = useMemo(
    () =>
      daemon === undefined || !props.open
        ? []
        : buildPluginCommandSources({
            // a plugin that leaves its UI out in simple mode offers no command either (its entries open its own screens)
            surfaces: runtime.listedSurfaces(daemon).filter(entry => !runtime.uiHidden(daemon, entry.id)),
            daemon,
            clientOf: plugin => runtime.client(daemon, plugin),
            navigate: href => leave(() => router.navigate(href)),
            screenHref: (...address) => screenHrefRef.current(...address),
            changed,
            ferret,
            appHook: name => runtime.appHook(daemon, name),
          }),
    [daemon, props.open, runtime, router, leave, changed, ferret, allowed],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `answers` re-lists when a plugin source's answer arrives.
  const sources = useMemo(
    () => [
      placeSource({
        daemons,
        daemon,
        // A machine's own places are the ones THAT machine has on; a device-wide place (a `/` path) is no machine's.
        screens: [...views.screens.values()].filter(screen => isPlaceOf(screen, daemon, offeredOn)),
        routes,
        navigate: href => leave(() => router.navigate(href)),
      }),
      settingsSource({
        daemon,
        surfaces: runtime.listedSurfaces(daemon),
        navigate: href => leave(() => router.navigate(href)),
      }),
      deviceLayoutSource(owner ?? DEFAULT_LAYOUT, layouts),
      ...pluginSources,
    ],
    [daemons, daemon, views, routes, router, leave, owner, layouts, pluginSources, answers, runtime, offeredOn],
  );
  return <CommandBar open={props.open} focusSignal={props.focusSignal} onClose={props.onClose} sources={sources} />;
}

export function Frame() {
  const { runtime, plan, scroll } = useShell();
  useRuntimeVersion(runtime);
  // With an overlay screen on the address, the page under it stays the frame's page (see overlay-layers.tsx).
  const { under, over, overKey, ownChat, overChat, nothingUnder } = useLayers();
  const route = under.route;
  // An overlay over the page hides the phone's own bars, except over the chat of its own ferret: the sheet then covers the messages only.
  const coversPage = over !== undefined && ownChat === null;
  const entryKey = under.entryKey;
  const daemon = routeDaemon(route);
  // A ferret's own page: the chat, whose top chrome is one slim row (shell.css `[data-chat-chrome]`, chat-menu.tsx).
  // A machine this browser cannot use at all (refused, unreadable, needs an update, not paired…) is ONE full page, not an empty shell.
  const stop = daemon === undefined ? undefined : stopOf(runtime, daemon);
  const chat = isChatRoute(route) && stop === undefined;
  // Opened while the machine is away: every page of it says so, and no loader turns for ever. A settings page has its own line.
  const away =
    daemon !== undefined && stop === undefined && route.kind !== 'daemon-settings' && runtime.openedAway(daemon);
  // A screen that declares `chrome: 'none'` (first-run setup), or the stop page, is drawn alone: no drawer, bars, side column or command bar.
  const bare = stop !== undefined || (route.kind === 'screen' && route.screen.chrome === 'none');
  const [bar, setBar] = useState({ open: false, signal: 0 });
  // Ctrl-K opens nothing on a chrome-less screen (no bar is drawn, so it must not wait open for the next screen).
  const openBar = useCallback(
    () => (bare ? undefined : setBar(current => ({ open: true, signal: current.signal + 1 }))),
    [bare],
  );
  const closeBar = useCallback(() => setBar(current => ({ ...current, open: false })), []);
  const findRef = useRef<HTMLButtonElement | null>(null);
  useFindShortcut(findRef, openBar);
  // Cmd/Ctrl+B has no drawer to toggle on a chrome-less screen, and must not change the remembered rail setting there.
  useDrawerShortcut(!bare);
  // The visible height (`--app-h`) and the keyboard-open attribute every screen lays itself out by, as today.
  useAppViewport();
  // The frame root, handed to the shell's own overlays (the machine picker, S10) so they draw above every plugin sheet.
  const [frameRoot, setFrameRoot] = useState<HTMLElement | null>(null);
  const [mainEl, setMainEl] = useState<HTMLElement | null>(null);
  const columns = useRef<HTMLDivElement>(null);
  const lines = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () =>
      columns.current === null || lines.current === null ? undefined : roomUnderLines(lines.current, columns.current),
    [],
  );
  /** The machine a page line is about: gone once it is unpaired or refuses this device, unnamed while it is the one on screen or the only one. */
  const whereIs = (id: string): string | null | undefined => {
    const paired = runtime.daemons.get(id);
    if (paired === undefined || runtime.isRefused(id)) return undefined;
    const everyone = runtime.daemons.snapshot().daemons;
    return id === daemon || everyone.length === 1 ? null : distinctDaemonName(paired, everyone);
  };
  return (
    <FrameRootContext.Provider value={frameRoot}>
      <UnderPage nothing={nothingUnder} over={over} overKey={overKey} under={under}>
        <UnsavedChangesGuard overlayOpen={over !== undefined}>
          <div
            ref={setFrameRoot}
            className={`fy-frame${plan.nav.side === 'bottom' && !bare && !coversPage ? ' fy-frame--nav-bottom' : ''}`}
            data-chrome={bare ? 'none' : undefined}
            data-chat-chrome={chat ? '' : undefined}
            data-layout={plan.layoutId}
          >
            {bare ? null : (
              <Drawer
                daemon={daemon}
                navDaemon={daemon ?? runtime.daemons.snapshot().selected ?? undefined}
                route={route}
                findRef={findRef}
                onFind={openBar}
              />
            )}
            <div className="fy-body">
              {bare || coversPage ? null : <PhoneTitleBar />}
              {/* THE STATUS STRIP: where the views mounted at the frame root draw what they draw IN FLOW — a line a watcher
      says ("Couldn't reach it through the relay…"), a banner. They sit here, a row above the
      columns, never as a child of the frame's own row: a line placed beside the body is a COLUMN of the frame and takes its
      width from the page (the agenda's item column fell from v4's ~680px to 350px at 1280). An overlay a view draws is
      fixed or portalled and does not care where it is mounted; an empty strip takes no room. */}
              <div className="fy-status" data-slot="status">
                {/* Every plugin's device views, once each (S3): the one taker of its keyed fragments, over every machine. */}
                <DeviceViews />
                {/* "Your answer did not count": said here, wherever the person is, until they close it (fixed, so nothing moves). */}
                <NotCountedNotices />
                {/* Every plugin's background views, once per paired daemon where it may run (S5): watchers and overlays. */}
                <BackgroundViews />
                {/* A machine a pairing just made, and that has no name of the owner's, offers to be named (skippable),
      on its Home only: not mounted elsewhere, the offer is not used up unseen and holds no other banner back. Not under an
      overlay either: it takes the cursor, which on a phone opens the keyboard over the item. */}
                {/* Not on a chrome-less screen: first-run setup owns the whole frame and draws its own Machine-name page,
      so the strip would be a second name form above it, pushing Back/Next off screen. */}
                {daemon !== undefined &&
                !bare &&
                over === undefined &&
                showsNameStep(runtime.daemons, daemon, route) ? (
                  <NameThisMachine key={daemon} daemon={daemon} />
                ) : null}
              </div>
              <div className="fy-columns" ref={columns}>
                {/* THE CONNECTION LINES hang over the top of the page and take NO room of their own (`.fy-status-float`): a line that comes or goes
      moves nothing under it. THE DEAD-COMPUTER BAR: the computer of this route has not answered past the grace, and the page keeps what it had (a full
      stop page carries the same three ways itself). On the first-run setup rail too: nothing there may sit silent behind a dead computer. The
      offline line says the page shows what this device kept. Both are drawn above an open item's sheet, so they are seen with an item open. */}
                <div className="fy-status-float" data-slot="status-float" ref={lines}>
                  {daemon !== undefined && stop === undefined ? <DeadComputerBar daemon={daemon} /> : null}
                  {daemon === undefined ? null : (
                    <MachineOfflineLine daemon={daemon} away={away} words={openedAwayWords} />
                  )}
                </div>
                <main className="fy-main" data-machine-offline={away ? '' : undefined} data-slot="main" ref={setMainEl}>
                  {chat ? <ChatMenu covered={over !== undefined} /> : null}
                  <PageScrollRegion entryKey={entryKey} memory={scroll}>
                    {stop === undefined ? (
                      <PluginLayoutHost route={route} daemon={daemon}>
                        <Main route={route} navDaemon={daemon ?? runtime.daemons.snapshot().selected ?? undefined} />
                      </PluginLayoutHost>
                    ) : (
                      <MachineStopPage daemon={daemon} facts={stop} />
                    )}
                  </PageScrollRegion>
                </main>
                {/* What the person's HOME machine added to the app: its overlays, confined to the main area (never over the
      drawer, the machine picker, Settings or a dialog) and not drawn on a Settings page. */}
                <OverlayLayer
                  hidden={bare || route.kind === 'device-settings' || route.kind === 'daemon-settings'}
                  region={mainEl}
                />
                {!bare ? <RightSide daemon={daemon} route={route} /> : null}
                {over === undefined ? null : (
                  <OverlayFrame over={over} overChat={overChat} overKey={overKey} ownChat={ownChat} under={under} />
                )}
              </div>
              {plan.nav.side === 'bottom' && !bare && !coversPage ? (
                <BottomNav daemon={daemon ?? runtime.daemons.snapshot().selected ?? undefined} />
              ) : null}
            </div>
            {bare ? null : (
              <ShellCommandBar
                daemon={daemon ?? runtime.daemons.snapshot().selected ?? undefined}
                open={bar.open}
                focusSignal={bar.signal}
                onClose={closeBar}
              />
            )}
            {/* One passkey prompt for the whole app (Access's): any daemon call refused for want of an unlock or a step-up
      raises it, and only the machine on screen may raise a background one (G95, G105). */}
            <PasskeyMount
              onScreen={
                over?.daemon ?? runtime.passkeyOnScreen.chosen() ?? daemon ?? runtime.daemons.snapshot().selected
              }
            />
            {/* What came of an act whose menu, drawer or popover may be shut by now. */}
            <PageLines whereIs={whereIs} />
            {/* A plain click on a link of the app is a router step, never a reload: a call goes on across it. */}
            <InAppLinks />
            {/* Words marked on any surface that says what it shows can be quoted into the message box in front. */}
            <QuoteSelection />
            {/* A link tapped with the installed app open is opened here, inside the unsaved-changes guard (S3). */}
            {runtime.launchLinks === undefined ? null : <LaunchLinks inbox={runtime.launchLinks} />}
          </div>
        </UnsavedChangesGuard>
      </UnderPage>
    </FrameRootContext.Provider>
  );
}
