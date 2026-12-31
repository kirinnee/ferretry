import { skeletonSentence } from '@ferretry/kernel/contract';
import {
  Component,
  type ErrorInfo,
  type ReactNode,
  Suspense,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { insertInDeclaredOrder, type PanelRef, type ScreenRef } from '../layout/engine.ts';
import { isRequiredPanel, REQUIRED_WHOLE_SLOTS } from '../layout/required-parts.ts';
import { useRouter } from '../router/router.tsx';
import { ActionButton } from '../ui/action-button.tsx';
import { Loading, useHeldLoading } from '../ui/loading.tsx';
import { Reported } from '../ui/reported.tsx';
import { FetchedPanel, FetchedView, inListOrder, useWalledPanels } from '../loading/panels.tsx';
import { FrameViewSchema } from '../plugin-kit/frame-view.ts';
import { useOptionalShell, useRuntimeVersion, useShell, WithoutShell } from './context.tsx';
import { useDaemonChooser } from './daemon-chooser.tsx';
import { useDrawWhenLoaded } from './draw-when-loaded.ts';
import { LongWait } from './long-wait.tsx';
import { reloadForNewest } from './newer-app.ts';
import { isFileFailure } from './part-file.ts';
import { identityOf, WithPluginIdentity } from './plugin-identity.tsx';
import type { ShellRuntime } from './runtime.ts';
import { UpdatesBehind } from './updates-behind.tsx';
import type { UpdateDoorCalls } from './update-now.tsx';
import { WithViewPlace } from './view-place.tsx';

/**
 * WHERE PLUGIN VIEWS ARE DRAWN. Every plugin screen, panel and settings tab goes through {@link PluginView}, which
 * asks the runtime first: a blocked package shows its one line (§9.6), a skeleton half the skeleton sentence (§7),
 * a half whose build threw one line; only an allowed, built half's component renders. Every other plugin keeps
 * working whatever one of them does.
 */

/**
 * The calls of the update door of a computer, when this is Settings › Updates and the page cannot be drawn only because that computer is
 * older than this app (the plugin's contract differs or the plugin is not listed) and it is connected; else `undefined`.
 */
function updatesBehindCalls(
  runtime: ShellRuntime,
  daemon: string,
  plugin: string,
  section: string,
): UpdateDoorCalls | undefined {
  if (plugin !== 'updates' || section !== 'settings') return undefined;
  const standing = runtime.standing(daemon, plugin);
  if (standing.state !== 'blocked' || (standing.reason !== 'different' && standing.reason !== 'missing'))
    return undefined;
  if (runtime.remedy(daemon) !== 'update-daemon') return undefined;
  const connection = runtime.connection(daemon);
  return connection.kind === 'connected' ? connection.client.forPackage('updates') : undefined;
}

/** One quiet line in place of a view. */
export function ShellLine({
  children,
  tone = 'info',
}: {
  readonly children: ReactNode;
  readonly tone?: 'info' | 'warn';
}) {
  return (
    <p className={`fy-shell-line fy-shell-line--${tone}`} role="status">
      {children}
    </p>
  );
}

/**
 * WHAT A VIEW SHOWS WHILE IT WAITS (the one loading system, `ui/loading.tsx`). A page-sized view (a screen, a settings
 * tab) is the whole area the person is looking at, so it draws the page animation — once, because only one is on
 * screen. Anything smaller (a panel in a slot, a renderer) draws NOTHING of its own and tells the shell's one top bar
 * instead: ten panels waiting on the same daemon are one bar, never ten stacked lines.
 * `code`: a page waiting for its own code has no answer that could fail, so it says when the wait is long ({@link LongWait}).
 */
function Waiting({
  page,
  label,
  code = false,
}: {
  readonly page: boolean;
  readonly label: string;
  readonly code?: boolean;
}) {
  return (
    <Loading className="fy-loading--fill" kind={page ? 'page' : 'bar'} label={label}>
      {page && code ? <LongWait label={label} /> : null}
    </Loading>
  );
}

/**
 * A PART THAT DID NOT LOAD: its file is one this page was not given, the way a page left open over two updates meets a part it never
 * opened. A press brings the page the computer is on now (`reloadForNewest`, the one the line at the top uses); nothing reloads by itself.
 */
function PartDidNotLoad({ title }: { readonly title: string }) {
  return (
    <div className="flex flex-wrap items-center gap-sm">
      <ShellLine tone="warn">{title} did not load.</ShellLine>
      <ActionButton busyLabel="Getting it…" onAction={() => reloadForNewest()} variant="primary">
        Reload to open this
      </ActionButton>
    </div>
  );
}

/**
 * A view that throws while rendering is contained to its own box, and one that SUSPENDS (a lazy half's first draw) is
 * too: only its own box shows "Loading {title}…" until its chunk arrives, and the frame around it is never blanked (S10).
 */
export class ViewBoundary extends Component<
  {
    readonly title: string;
    readonly children: ReactNode;
    readonly fallback?: ReactNode;
    /** Whether this view is page-sized, which decides how it waits ({@link Waiting}). */
    readonly page?: boolean;
    /** A panel of a slot: the SLOT holds one `Suspense` for all of them, so none draws before the rest (one readiness gate). */
    readonly shared?: boolean;
    /** Told once when the view throws, so a host that replaced the page can put it back. */
    readonly onFailed?: (reason: string) => void;
  },
  { failed: boolean; file: boolean }
> {
  override state = { failed: false, file: false };

  static getDerivedStateFromError(error: unknown): { failed: boolean; file: boolean } {
    return { failed: true, file: isFileFailure(error) };
  }

  override componentDidCatch(error: unknown, _info: ErrorInfo): void {
    // Contained: the shell shows one line; the error is the plugin's to fix. A host that replaced the page is told.
    this.props.onFailed?.(`${this.props.title} ${isFileFailure(error) ? 'did not load' : 'stopped working'}`);
  }

  override render(): ReactNode {
    const { fallback } = this.props;
    if (this.state.failed) {
      if (fallback !== undefined) return <>{fallback}</>;
      if (this.state.file) return <PartDidNotLoad title={this.props.title} />;
      return <ShellLine tone="warn">{this.props.title} stopped working on this screen.</ShellLine>;
    }
    // A panel of a slot is drawn under the slot's own Suspense: the slot is one readiness gate, so no panel draws before the rest.
    if (this.props.shared === true) return this.props.children;
    return (
      <Suspense
        fallback={
          fallback === undefined ? (
            <Waiting code page={this.props.page === true} label={`Loading ${this.props.title}…`} />
          ) : (
            fallback
          )
        }
      >
        {this.props.children}
      </Suspense>
    );
  }
}

type Section = 'screens' | 'panels' | 'settings' | 'renderers';

interface PluginViewProps {
  readonly daemon: string;
  readonly plugin: string;
  readonly section: Section;
  readonly id: string;
  readonly props: Record<string, unknown>;
  /**
   * What stands in when the view cannot be drawn (blocked, not built, failed to start, throws, still loading) instead of
   * the shell's one line: for a view that REPLACES something the host can draw itself, which stays readable.
   */
  readonly fallback?: ReactNode;
  /** Drawn as one of a slot's panels, under the slot's own single `Suspense` ({@link PanelSlot}). */
  readonly shared?: boolean;
  /**
   * Drawn BESIDE the page (the side column's screen), not as the page: it waits on the shell's one top bar and never draws a
   * page loader of its own, because the page itself already stands under the one centred loader.
   */
  readonly aside?: boolean;
  /**
   * Told why when this view cannot be drawn (hidden, blocked, not built, failed to start, throws): a host that REPLACED the
   * page with views (a plugin layout) listens, puts the normal page back and says why. Unset, nothing changes.
   */
  readonly onUnavailable?: (reason: string) => void;
}

/** The view a plugin's half draws in this place; `undefined` while the half is not built, blocked or failed. */
const viewOf = (runtime: ShellRuntime, daemon: string, plugin: string, section: Section, id: string): unknown => {
  if (runtime.blockedLine(daemon, plugin) !== undefined) return undefined;
  const half = runtime.half(daemon, plugin);
  return half?.kind === 'built' ? half[section][id] : undefined;
};

export function PluginView({
  daemon,
  plugin,
  section,
  id,
  props,
  fallback,
  shared,
  aside,
  onUnavailable,
}: PluginViewProps) {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  // Who is drawn here (§1.1): this plugin, on a daemon, with its own reach into every paired daemon (S2).
  const identity = useMemo(() => identityOf(runtime, plugin, 'daemon'), [runtime, plugin]);
  const title = runtime.titleOf(plugin);
  const stood = (line: ReactNode, why = `${title} cannot be drawn here`): ReactNode => (
    <Reported onReported={onUnavailable} reason={why}>
      {fallback === undefined ? line : fallback}
    </Reported>
  );
  const blocked = runtime.blockedLine(daemon, plugin);
  const page = aside !== true && (section === 'screens' || section === 'settings');
  // Still waiting for the daemon to say what it offers: a loader, not a sentence per view (a page of panels was a stack of
  // them). Held steady (`useHeldLoading`): never shown for a fast answer, never blinked off and on for a slow one.
  const waiting = blocked !== undefined && runtime.waiting(daemon, plugin);
  const said = useRef(blocked);
  if (waiting) said.current = blocked;
  const held = useHeldLoading(waiting);
  // The view this plugin has ALREADY drawn here. A plugin that has drawn is not swapped for the fallback while its daemon is
  // only QUIET: the swap unmounted the whole view, composer included, and it came back fresh (chips lost, every mount
  // effect run again). Its tree stays in place and the reason is said in a line above it. Only two states are quiet: the
  // connection is lost (`unreachable`) or the daemon has not answered yet (`waiting`: connecting, plugin list unread). Every
  // other block says the plugin may not or cannot run here (off, missing, a version or contract mismatch, an unreadable
  // list, a refused device), so the view is NOT kept: it swaps to the fallback and a revoked view never stays usable.
  const drawn = useRef<{ readonly at: string; readonly view: (p: Record<string, unknown>) => ReactNode } | undefined>(
    undefined,
  );
  const at = `${daemon}\n${plugin}\n${section}\n${id}`;
  const framed = useRef<string | undefined>(undefined);
  useDrawWhenLoaded([viewOf(runtime, daemon, plugin, section, id)]);
  const loaded = runtime.loading?.plugins(daemon).find(candidate => candidate.entry.id === plugin);
  if (loaded?.resolution.kind === 'fetched') {
    if (runtime.uiHidden(daemon, plugin))
      return (
        <Reported onReported={onUnavailable} reason={`${title} is turned off on this machine`}>
          {fallback ?? null}
        </Reported>
      );
    const quiet = waiting || (blocked !== undefined && runtime.connection(daemon).kind === 'unreachable');
    if (blocked === undefined || (quiet && framed.current === at)) {
      const view = FrameViewSchema.safeParse({ section, id, props });
      if (!view.success)
        return stood(<ShellLine tone="warn">This plugin view cannot receive these props in a frame.</ShellLine>);
      framed.current = at;
      return (
        <FetchedView
          daemon={daemon}
          plugin={plugin}
          view={view.data}
          {...(onUnavailable === undefined ? {} : { onUnavailable })}
        />
      );
    }
  }
  framed.current = undefined;
  let kept = drawn.current?.at === at ? drawn.current.view : undefined;
  if (kept !== undefined && blocked !== undefined && !waiting && runtime.connection(daemon).kind !== 'unreachable') {
    drawn.current = undefined;
    kept = undefined;
  }
  if (kept === undefined) {
    // Still waiting for the machine is a wait, not a failure: nothing is reported to a host that replaced the page.
    if (held) return fallback === undefined ? <Waiting page={page} label={said.current ?? 'Loading…'} /> : fallback;
    if (blocked !== undefined) {
      // Only the contract of Updates differs on a computer older than this app: the one page that could update it is a line with no
      // way to do so. The door answers across builds, so the press is drawn here (`UpdatesBehind`).
      const calls = updatesBehindCalls(runtime, daemon, plugin, section);
      if (calls !== undefined) return stood(<UpdatesBehind calls={calls} />, blocked);
      return stood(<ShellLine tone="warn">{blocked}</ShellLine>, blocked);
    }
  }
  // ONE tree shape for ready and for blocked-after-drawn: the line is the fragment's first child (`null` when ready), so going
  // quiet and coming back never moves the view and React keeps it mounted. Where the view is drawn (S1): ITS daemon's
  // machine, feed and authority, never the selected daemon's.
  const drawnView = (Rendered: (p: Record<string, unknown>) => ReactNode, line?: string): ReactNode => (
    <>
      {line === undefined ? null : <ShellLine tone="warn">{line}</ShellLine>}
      <ViewBoundary
        title={title}
        fallback={fallback}
        page={page}
        shared={shared === true}
        {...(onUnavailable === undefined ? {} : { onFailed: onUnavailable })}
      >
        <WithPluginIdentity identity={identity}>
          <WithViewPlace place={runtime.place(daemon)}>
            <Rendered {...props} />
          </WithViewPlace>
        </WithPluginIdentity>
      </ViewBoundary>
    </>
  );
  if (kept !== undefined && blocked !== undefined) return drawnView(kept, blocked);
  const half = runtime.half(daemon, plugin);
  if (half === undefined || half.kind === 'skeleton')
    return stood(<ShellLine>{skeletonSentence(title)}</ShellLine>, `${title} is not built for this app yet`);
  if (half.kind === 'failed')
    return stood(<ShellLine tone="warn">{title} could not start in this app.</ShellLine>, `${title} could not start`);
  const view = half[section][id] as ((p: Record<string, unknown>) => ReactNode) | undefined;
  if (view === undefined)
    return stood(<ShellLine>{skeletonSentence(title)}</ShellLine>, `${title} has no such view here`);
  drawn.current = { at, view };
  return drawnView(view);
}

/**
 * A DAEMON-LESS SCREEN (an absolute path: a share link's landing page, first-run setup, the page a pairing link opens).
 * It is drawn with the route's parameters, the router's `navigate` and the address read on demand — and no daemon
 * client: it is never given a default daemon, the first, or the last used (`DaemonlessScreenProps` has no field for
 * one). A plugin that gave no view for it draws the skeleton line.
 *
 * The props are not the only way to a daemon: the shell context is another. The view is drawn under {@link WithoutShell},
 * so `usePairedDaemons`, `useAppHook`, `PanelSlot`, `RendererView` and every other reader of the shell find none
 * and answer as they do outside a shell (nothing listed, nothing drawn). Its plugin identity has NO reach, so
 * `useEveryDaemon` answers `[]` there (MA4).
 */
function DaemonlessScreen({
  screen,
  params,
}: {
  readonly screen: ScreenRef;
  readonly params: Readonly<Record<string, string>>;
}) {
  const { runtime } = useShell();
  const router = useRouter();
  const identity = useMemo(
    () => identityOf(runtime, screen.plugin, 'daemonless', screen.id),
    [runtime, screen.plugin, screen.id],
  );
  const { chooseDaemon, picker } = useDaemonChooser(screen.plugin);
  const View = runtime.daemonlessView(screen.plugin, screen.id);
  useDrawWhenLoaded([View]);
  if (View === undefined) return <ShellLine>{skeletonSentence(screen.label)}</ShellLine>;
  return (
    <>
      <ViewBoundary title={runtime.titleOf(screen.plugin)} page>
        <WithPluginIdentity identity={identity}>
          <WithoutShell>
            <View params={params} navigate={router.navigate} location={runtime.location} chooseDaemon={chooseDaemon} />
          </WithoutShell>
        </WithPluginIdentity>
      </ViewBoundary>
      {picker}
    </>
  );
}

export function ScreenView({
  daemon,
  screen,
  params,
  aside = false,
}: {
  readonly daemon: string | undefined;
  readonly screen: ScreenRef;
  readonly params: Readonly<Record<string, string>>;
  /** Drawn beside the page (the side column), so it waits on the top bar, not a second page loader. */
  readonly aside?: boolean;
}) {
  const shell = useOptionalShell();
  const daemonless = screen.path.startsWith('/');
  // A page whose plugin is off on this machine is drawn by the page that stands in for it (`nav.insteadOf`), so a person standing on it when the
  // plugin is switched, or following an old link to it, lands on the one entry's other page and not on a "turned off" line.
  const standIn =
    shell === null || daemon === undefined || daemonless || shell.offeredOn(daemon, screen.plugin)
      ? undefined
      : [...shell.views.screens.values()].find(
          each => each.insteadOf === `${screen.plugin}.${screen.id}` && shell.offeredOn(daemon, each.plugin),
        );
  if (standIn !== undefined) return <ScreenView aside={aside} daemon={daemon} params={params} screen={standIn} />;
  // A daemon-less screen is drawn without a daemon and ONLY without one: never under a `/d/<daemon>/` prefix.
  if (daemon === undefined) {
    return daemonless ? (
      <DaemonlessScreen key={`${screen.plugin}.${screen.id}`} screen={screen} params={params} />
    ) : (
      <ShellLine>{skeletonSentence(screen.label)}</ShellLine>
    );
  }
  if (daemonless) return <ShellLine>{skeletonSentence(screen.label)}</ShellLine>;
  return (
    <PluginView
      daemon={daemon}
      plugin={screen.plugin}
      section="screens"
      id={screen.id}
      props={{ params }}
      aside={aside}
    />
  );
}

/**
 * Every panel the layout places in one slot, for one daemon and one subject (a ferret, a card).
 *
 * A slot a plugin screen OFFERS (`<plugin>.<name>`) may take `props`: the data and callbacks that plugin's contract
 * declares for it, handed to every panel mounted there next to the `subject`. The shell does not read them.
 */
export function PanelSlot({
  daemon,
  slot,
  subject,
  props,
  phone,
  include,
  mountEarly,
  onPanelFailed,
  quietWhenOff = false,
}: {
  readonly daemon: string;
  readonly slot: string;
  readonly subject?: string;
  readonly props?: Readonly<Record<string, unknown>>;
  /**
   * An OPTIONAL place (a notice above the message box, a readout in the composer): a panel whose plugin is POSITIVELY off on THIS machine
   * is left out WITHOUT a word, instead of the shell's "X is off on this daemon" line. So is one that is CLOSED because this app and the machine are
   * different builds: the one line at the top of the page says so for all of them, and a line for each filled a phone and pushed the message box off
   * it. Any other state (quiet, reconnecting) goes on to the view as before. A page a person opened by name leaves this off and still says why it is empty.
   */
  readonly quietWhenOff?: boolean;
  /** Draws only the panels this accepts: a host that splits one slot across two places (the composer's row and its status line). */
  readonly include?: (panel: PanelRef) => boolean;
  /**
   * The side column only (`phone` is given): a panel is MOUNTED when it is first on show, not before, so a panel nobody opens asks the
   * daemon nothing — at phone width the page used to mount every panel of the column, hidden, and each read on its own timer. This says
   * which panels are mounted from the start anyway: the ones whose own reads fill the tab row (`useWorkspaceInstanceList`: the open
   * terminals, browser pages and phones are tabs before anybody opens their panel). Once on show a panel stays mounted behind the
   * others, as before (a terminal keeps its stream).
   */
  readonly mountEarly?: (panel: PanelRef) => boolean;
  /** Told `<plugin>.<id>` of a panel that cannot be drawn (it threw, its half did not start, it is blocked). Keep it stable. */
  readonly onPanelFailed?: (panel: string) => void;
  /**
   * On a phone the slot shows ONE panel at a time, full width (`ferret-workspace.tsx`). `active` is the panel on show
   * (`<plugin>.<id>`), or none while another tab (the chat) is; a panel is mounted when it is first on show (`mountEarly` names the
   * few that are mounted from the start) and stays mounted after, only the active one drawn, so a terminal keeps its stream while
   * another tab is open. `labelledBy` names the chip each panel answers to.
   */
  readonly phone?: {
    readonly active: string | undefined;
    readonly labelledBy: (panel: string) => string;
  };
}) {
  // Outside a shell (a plugin's own harness or suite) there is no layout, so no panel is placed.
  const placed: readonly PanelRef[] = useSlotPanels(slot, daemon);
  const shell = useOptionalShell();
  // Re-read when the runtime changes: an inventory read can turn a plugin on or off on this machine.
  useSyncExternalStore(shell?.runtime.subscribe ?? NEVER_CHANGES, shell?.runtime.version ?? NO_VERSION);
  const wanted = include === undefined ? placed : placed.filter(include);
  const panels =
    quietWhenOff && shell !== null
      ? wanted.filter(
          panel =>
            !shell.runtime.pluginOff(daemon, panel.plugin) &&
            (shell.runtime.blockedLine(daemon, panel.plugin) === undefined ||
              !shell.runtime.partClosed(daemon, panel.plugin)),
        )
      : wanted;
  // The slot's own `Suspense` holds every panel back, so the slot asks for the draw, for the panels that are drawn now.
  const drawnNow = panels.filter(
    panel =>
      panel.walled !== true &&
      (phone === undefined || mountEarly?.(panel) === true || phone.active === `${panel.plugin}.${panel.id}`),
  );
  useDrawWhenLoaded(
    shell === null ? [] : drawnNow.map(panel => viewOf(shell.runtime, daemon, panel.plugin, 'panels', panel.id)),
  );
  // The panels that have been on show: they stay mounted from then on. Adjusted while rendering, so the first showing draws at once.
  const [shownBefore, setShownBefore] = useState<ReadonlySet<string>>(() => new Set());
  const onShow = phone?.active;
  if (onShow !== undefined && !shownBefore.has(onShow)) setShownBefore(new Set([...shownBefore, onShow]));
  if (panels.length === 0) return null;
  return (
    <div className="fy-slot" data-slot={slot} data-phone-active={phone?.active}>
      {/* ONE readiness gate for the whole slot: a panel whose view is still arriving holds the others back, so the slot
          draws once, together, under the one bar — never panel by panel. */}
      <Suspense fallback={<Loading kind="bar" />}>
        {panels.map(panel => (
          <div
            key={`${panel.plugin}.${panel.id}`}
            // The ferret's side column (`phone` is given only there) is a box that cuts: it carries the style's outer room (`styles/outer-room.css`), the PANEL one: what it holds is panels and tiles with their shadows.
            className={phone === undefined ? 'fy-panel' : 'fy-panel fy-outer-room'}
            data-room={phone === undefined ? undefined : 'panel'}
            data-panel={`${panel.plugin}.${panel.id}`}
            {...(phone === undefined
              ? {}
              : {
                  role: 'tabpanel',
                  'aria-labelledby': phone.labelledBy(`${panel.plugin}.${panel.id}`),
                  'data-phone-shown': phone.active === `${panel.plugin}.${panel.id}` ? '' : undefined,
                })}
          >
            {phone !== undefined &&
            mountEarly?.(panel) !== true &&
            !shownBefore.has(`${panel.plugin}.${panel.id}`) &&
            phone.active !== `${panel.plugin}.${panel.id}` ? null : panel.walled === true ? (
              <FetchedPanel
                daemon={daemon}
                panel={panel.id}
                plugin={panel.plugin}
                {...(subject === undefined ? {} : { subject })}
              />
            ) : (
              <PluginView
                daemon={daemon}
                plugin={panel.plugin}
                section="panels"
                id={panel.id}
                props={subject === undefined ? { ...props } : { ...props, subject }}
                shared
                {...(onPanelFailed === undefined
                  ? {}
                  : { onUnavailable: () => onPanelFailed(`${panel.plugin}.${panel.id}`) })}
              />
            )}
          </div>
        ))}
      </Suspense>
    </div>
  );
}

/**
 * A BODY THE PANELS OF A SLOT MAY REPLACE: the host's own `fallback`, or — where a layout places panels in `slot` —
 * what they draw instead. The panels are NESTED in layout order, with no wrapper around any of them: the first is
 * handed the second as its `fallback` prop (and the last the host's), so a panel that does not recognise what it was
 * given returns `fallback` as it is. A panel that cannot be drawn (blocked, not built, throws, still loading) leaves
 * the next one in its place, and the host's body at the end, so what the slot replaces stays readable. No shell, no
 * panel: just `fallback`.
 */
export function PanelReplace({
  daemon,
  slot,
  subject,
  props,
  fallback,
}: {
  readonly daemon: string;
  readonly slot: string;
  readonly subject?: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly fallback: ReactNode;
}) {
  const panels = useSlotPanels(slot);
  const drawn = panels.reduceRight<ReactNode>(
    (inner, panel) => (
      <PluginView
        daemon={daemon}
        fallback={inner}
        id={panel.id}
        key={`${panel.plugin}.${panel.id}`}
        plugin={panel.plugin}
        props={subject === undefined ? { ...props, fallback: inner } : { ...props, subject, fallback: inner }}
        section="panels"
      />
    ),
    fallback,
  );
  return <>{drawn}</>;
}

/**
 * The panels the layout places in `slot` here, in order; none outside a shell. With `daemon`, also the panels of the
 * plugins that machine served and the app runs walled (`loading/panels.tsx`): only that machine's, never another's.
 */
export function useSlotPanels(slot: string, daemon?: string): readonly PanelRef[] {
  const shell = useOptionalShell();
  const walled = useWalledPanels(daemon, slot);
  return useMemo(() => {
    if (shell === null) return NO_PANELS;
    const placed = shell.plan.panels(slot);
    if (walled.length === 0) return placed;
    const named = shell.plan.named(slot);
    if (named === undefined)
      return [...placed, ...walled].sort((a, b) => a.order - b.order || a.plugin.localeCompare(b.plugin));
    const listed = inListOrder(named, placed, walled);
    // A part a person is waited on for is never left out (`layout/required-parts.ts`): the plan already put back the compiled
    // ones; a panel this machine serves joins them in a slot that is required whole, whether or not the layout invites it.
    const owed = [...placed, ...walled].filter(
      panel =>
        !listed.includes(panel) &&
        (panel.walled === true
          ? REQUIRED_WHOLE_SLOTS[slot] !== undefined
          : isRequiredPanel(slot, panel.plugin, panel.id)),
    );
    return insertInDeclaredOrder(listed, owed);
  }, [shell, slot, walled]);
}
const NO_PANELS: readonly PanelRef[] = [];

/**
 * Whether the layout places any panel in `slot` here: false outside a shell. A screen that offers a slot draws its own
 * fallback where no panel is placed (the composer its attach button, in a suite or a detached box).
 */
export function useSlotHasPanels(slot: string): boolean {
  const shell = useOptionalShell();
  return shell !== null && shell.plan.panels(slot).length > 0;
}

const NEVER_CHANGES = () => () => undefined;
const NO_VERSION = () => 0;

/**
 * Whether the layout places a panel in `slot` AND its plugin may run on `daemon` (not off, missing, paused or needing an
 * update there): for an OPTIONAL row or toolbar slot, where the shell's one "X is off on this daemon" line under every
 * row would be noise, not information. Re-reads when the runtime changes (an inventory read that allows or blocks the
 * plugin). False outside a shell. A screen that WANTS the blocked line uses {@link useSlotHasPanels} and `PanelSlot`.
 */
export function useSlotHasUsablePanels(daemon: string, slot: string): boolean {
  return useSlotPanelUsable(daemon, slot);
}

/**
 * Whether the layout places a panel in `slot` AND its plugin may run on `daemon`, for ONE plugin's panel (`plugin`, and its `id`
 * when given): what a line that is drawn elsewhere on the page asks before it leaves its own copy out ("said once", only when the one
 * that says it can be drawn). Re-reads when the runtime changes. False outside a shell.
 */
export function useSlotPanelUsable(daemon: string, slot: string, plugin?: string, id?: string): boolean {
  const shell = useOptionalShell();
  useSyncExternalStore(shell?.runtime.subscribe ?? NEVER_CHANGES, shell?.runtime.version ?? NO_VERSION);
  if (shell === null) return false;
  const { runtime, plan } = shell;
  return plan
    .panels(slot)
    .some(
      panel =>
        (plugin === undefined || panel.plugin === plugin) &&
        (id === undefined || panel.id === id) &&
        runtime.blockedLine(daemon, panel.plugin) === undefined,
    );
}
