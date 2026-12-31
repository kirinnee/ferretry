import {
  browserActivation,
  type ClientOrigin,
  DaemonClient,
  type RefusedWhy,
  type ShellPluginClient,
} from '../client/daemon-client.ts';
import { saidNothing, type Standing, standings, wholeDaemonWhy } from '../client/inventory.ts';
import {
  blockedLine,
  DEVICE_NOT_ACCEPTED_SENTENCE,
  remedyFor,
  type Remedy,
  deviceRefusedSentence,
  UNREADABLE_INVENTORY_SENTENCE,
  FERRETRY_FOUR_DETAIL,
  FERRETRY_FOUR_SENTENCE,
  wholeDaemonSentence,
} from '../client/sentences.ts';
import type { DaemonTransport } from '../client/transport.ts';
import { type DaemonList, daemonTitle, type PairedDaemon } from '../daemons/daemon-list.ts';
import { BUILD_TIME, type TestInstanceKind } from '@ferretry/kernel/contract';
import type { RouteDecl } from '@ferretry/kernel/manifest';
import { DaemonReachCache } from './every-daemon.ts';
import { GrantsCache } from './grants-cache.ts';
import { type DraftStores, noteClientDrafts, UNAVAILABLE_DRAFT_DOOR } from '../storage/held-drafts.ts';
import type { HeldStores } from '../storage/held-store.ts';
import { type DeviceSync, deviceSyncOver, type SyncPorts } from './device-sync.ts';
import { QuietBook, type Quiet } from './quiet.ts';
import { ShapeMemory } from './shape-memory.ts';
import type { PluginReach } from './plugin-identity.tsx';
import type { Authority, Axis, CapabilityName, ViewPlace } from './view-place.tsx';
import { type BuiltHalf, HalfCache } from '../surfaces/halves.ts';
import { indexSurfaces, type SurfaceEntry } from '../surfaces/registry.ts';
import { hidesUi, withoutUi } from '../surfaces/simple-mode-ui.ts';
import { DaemonLayouts } from '../layout/daemon-layout.ts';
import { noteClientDaemon } from '../connect/daemon-of.ts';
import { KeptAnswers, noteClientKept } from '../kept/kept-answers.ts';
import { dropAfterWrites } from '../kept/kept-client.ts';
import { keptPlaceOf } from '../kept/kept-rule.ts';
import type { PasskeyNeed, PasskeyProvision } from '../passkey/passkey.ts';
import { AppHookCache, appHookProviders } from '../surfaces/app-hooks.ts';
import type { SettingBinding } from './setting-bindings.ts';
import {
  type DaemonlessScreenProps,
  type DevicePanelSlot,
  type NavBadge,
  type NavShortcutsSource,
  type RegisteredBackgroundView,
  type RegisteredDeviceView,
  type RegisteredDevicePanel,
  type RegisteredIndicator,
  type RegisteredNavBadge,
  registeredBackgroundViews,
  registeredLinkProvider,
  registeredDevicePanels,
  registeredNavBadges,
  registeredNavShortcuts,
  registeredDeviceViews,
  registeredIndicators,
  registeredIntroducers,
  registeredForgets,
  registeredRefuseds,
  registeredFragments,
  registeredNotificationOpened,
  registeredSettingBindings,
} from '../connect/provides.ts';
import { type AddressBrowser, AddressTaker, type HoldClock, REAL_CLOCK } from '../router/address.ts';
import { viewsOf } from '../layout/engine.ts';
import { startNoWaitSync } from '../release/no-wait-sync.ts';
import { HandOffs } from './hand-off.ts';
import type { NotificationOpenInbox } from '../worker/notification-open.ts';
import type { LaunchInbox } from './launch-links.ts';
import type { LinkProvision } from '../ui/external-link.tsx';
import type { View } from '../surfaces/halves.ts';
import { bundledHashes, isSecurityPath, PluginListChanged, takenNames } from '../loading/claims.ts';
import { IndexedDbHalfStore } from '../loading/half-store.ts';
import { LoadingHub } from '../loading/hub.ts';
import { HookBus } from '../hooks/bus.ts';
import { HomeMachine } from '../hooks/home-machine.ts';
import { compiledAccess } from '../loading/compiled-access.ts';
import { verifyPluginList } from '../loading/plugin-list.ts';
import type { HalfBytesCache } from '../loading/resolver.ts';
import { WebCryptoRelayCrypto } from '../session/webcrypto.ts';
import { toHex } from '../loading/hex.ts';
import type { RelayCrypto } from '../session/wire/crypto.ts';
import type { KeyValueStore } from '../storage/records.ts';

/**
 * THE SHELL'S RUNTIME: one generated client per paired daemon, started on first use; the halves built against it;
 * and one change signal the React tree reads through `useSyncExternalStore`. No feature lives here.
 */

/**
 * How the shell reaches one daemon (§4.8, §4.13): the device's session claim (Access's non-extractable key) and the
 * carrier (Connections' choice) put together into a transport. Answers `undefined` when this device cannot open a
 * session to that daemon yet; the shell then says so and sends nothing.
 */
export type TransportFactory = (daemon: PairedDaemon) => Promise<DaemonTransport | undefined>;

/** How long after a navigation the new page's reads are its own, never the click's (the activation lasts ~5 s). */
const NAVIGATION_GRACE_MS = 5_000;

/** How this app's build stands against one machine's: the compare's answer, and whether either side has a stamp. */
export interface BuildStanding {
  readonly remedy: Remedy;
  /** Neither side carries a build stamp, so `remedy` cannot say which is older on equal versions. */
  readonly unstamped: boolean;
}

export interface ShellRuntimeOptions {
  readonly appVersion: string;
  /** The commit time this app was built from: this build's own `BUILD_TIME` unless a suite stands in another. */
  readonly appBuild?: number;
  readonly surfaces: readonly SurfaceEntry[];
  readonly daemons: DaemonList;
  /** Where this device keeps its home-machine choice; absent, it is kept in memory only. */
  readonly homeStorage?: KeyValueStore | null;
  /**
   * The device's sealed store of unsaved file drafts, one per daemon (`storage/held-drafts.ts`). Wiped when the machine is
   * unpaired, forgotten or paired again, or when the daemon at its address is not the one paired; NOT on a `4403` (a relay can
   * forge it), when a plugin's standing changes or when the device is locked. `null` (no IndexedDB): every draft lives in memory
   * for the page alone.
   */
  readonly drafts?: DraftStores | null;
  readonly connect: TransportFactory;
  /**
   * Access's passkey provision, read per connection (`passkey/passkey.ts`): its handler is what every daemon call
   * consults on an unlock or step-up refusal, its prompts what the frame mounts. Absent, nothing asks.
   */
  readonly passkey?: () => PasskeyProvision | undefined;
  /**
   * The plugins' daemon-less screens (`<plugin>.<screen>` → view) and the address this tab was opened at, read on
   * demand (`connect/provides.ts`). Absent, a daemon-less route draws the skeleton line.
   */
  readonly daemonless?: {
    readonly views: ReadonlyMap<string, View<DaemonlessScreenProps>>;
    readonly location: () => string;
  };
  /**
   * Calls its listener each time the app comes back to the foreground (`visibilitychange` to visible): a re-read
   * trigger for every machine's grants (S1). Absent, that trigger never fires.
   */
  readonly onVisible?: (listener: () => void) => () => void;
  /**
   * The address this tab shows (`window`), read for the plugins' declared fragments (S3) at construction — before the
   * first render and before any lazy chunk — and on every arrival. Absent, no fragment is ever read or held.
   */
  readonly address?: AddressBrowser;
  /** How long a machine whose plugin list fails on the way stays "loading" (`DaemonClientOptions.openingGraceMs`); a test hands 0. */
  readonly openingGraceMs?: number;
  /** How long a machine may stay silent before the page says so and offers the three ways on (`quiet.ts`); a test hands a small one. */
  readonly quietGraceMs?: number;
  /** The clock held fragments and hand-offs expire on; a test hands a fake one. */
  readonly clock?: HoldClock;
  /**
   * Whether a person is pressing something right now (the browser's transient user activation when absent): a read
   * sent while it holds, and not just after a navigation, is the person's and may open the passkey prompt (A555 r7).
   */
  readonly personActing?: () => boolean;
  /** The wall clock the navigation grace is measured on; a test hands a fake one. */
  readonly now?: () => number;
  /** The notification-tap inbox the entry point made before React mounted (S6); absent, no tap is routed. */
  readonly notificationOpens?: NotificationOpenInbox;
  /** The links the browser handed the open app (`launchQueue`), made before React mounted; absent, none is opened. */
  readonly launchLinks?: LaunchInbox;
  /**
   * What this device remembers of each machine's shape (plugin list and grants), so a reload draws at once and refreshes
   * behind (`shell/shape-memory.ts` says what is and is never kept). Absent, it lives in the daemon list's own store.
   */
  readonly shape?: ShapeMemory;
  /**
   * The device's sealed store of held reads, one per daemon (`storage/held-store.ts`). It is wiped when the machine is
   * unpaired or re-paired, when it refuses this device or is not the daemon paired, and when a plugin's standing there
   * changes. Absent (no IndexedDB), every held read lives in memory for the page alone.
   */
  readonly held?: HeldStores | null;
  /** What Device Sync runs on (`shell/device-sync.ts`). Absent, no machine has one and every screen asks the way it always did. */
  readonly sync?: SyncPorts | null;
  /**
   * Where a client half fetched from a daemon is kept, and the crypto its signed plugin list is verified with
   * (`loading/`). Absent, this browser's IndexedDB keeps them (nothing is kept where it is refused) and the platform's
   * WebCrypto verifies.
   */
  readonly loading?: { readonly cache?: HalfBytesCache; readonly crypto?: RelayCrypto };
}

const UNKNOWN: Authority = Object.freeze({ kind: 'unknown' });
const OPEN: Authority = Object.freeze({ kind: 'open' });
const NOT_GRANTED: Authority = Object.freeze({ kind: 'refused', refusal: 'not-granted' });

type Connection =
  | { readonly kind: 'connecting' }
  | { readonly kind: 'unreachable' }
  /** A session ended with `4403` here: not dialled again by this page; the pairing and its key are untouched (S12). */
  | { readonly kind: 'refused'; readonly replaced?: true }
  | { readonly kind: 'connected'; readonly client: DaemonClient; readonly transport: DaemonTransport };

const NO_BINDINGS: Readonly<Record<string, SettingBinding>> = Object.freeze({});

/** Every compiled package's standing on one daemon as one string: equal strings mean no half could now answer differently. */
function standingsKey(surfaces: readonly SurfaceEntry[], standing: (id: string) => Standing): string {
  return surfaces
    .map(entry => {
      const s = standing(entry.id);
      return s.state === 'allowed' ? `${entry.id}:allowed` : `${entry.id}:${s.reason}:${s.via ?? ''}`;
    })
    .join('\n');
}

/** A grace timer that runs this much later than it was set for says the page was asleep, not that the computer was quiet. */
const QUIET_SLEEP_SLACK_MS = 2_000;

export class ShellRuntime {
  readonly appVersion: string;
  readonly appBuild: number;
  readonly surfaces: readonly SurfaceEntry[];
  readonly byId: ReadonlyMap<string, SurfaceEntry>;
  readonly daemons: DaemonList;
  readonly #connect: TransportFactory;
  readonly #activation: () => boolean;
  readonly #now: () => number;
  #navigatedAt = Number.NEGATIVE_INFINITY;
  readonly #passkey: () => PasskeyProvision | undefined;
  readonly #daemonless: NonNullable<ShellRuntimeOptions['daemonless']>;
  readonly #connections = new Map<string, Connection>();
  readonly #halves: HalfCache;
  readonly #hooks = new AppHookCache();
  /** THE one per-daemon grants cache (S1): every authority answer reads it. */
  readonly #grants: GrantsCache;
  readonly #shape: ShapeMemory | undefined;
  readonly #held: HeldStores | undefined;
  readonly #drafts: DraftStores | null | undefined;
  /** The last answers the screens of a machine show at the press (`kept/kept-answers.ts`), wiped with its held reads. */
  readonly #kept = new Map<string, KeptAnswers>();
  readonly #syncPorts: SyncPorts | undefined;
  readonly #syncs = new Map<string, DeviceSync>();
  /** Every route a compiled manifest declares, by key: what `authorityOf` reads a capability from. */
  readonly #routes: ReadonlyMap<string, RouteDecl>;
  readonly #places = new Map<string, { readonly version: number; readonly place: ViewPlace }>();
  /** Each plugin's rows on every daemon (S2), per client origin, over the one client cache. */
  readonly #reach = new DaemonReachCache(this);
  #handlerWatched = false;
  /** The machine a daemon-less screen's chooser handed out, counted as on screen until its screen goes (S10). */
  #chosenOnScreen: { readonly daemon: string } | undefined;
  /** The owner's layout per daemon (the Layouts plugin), read through each daemon's guarded client. */
  readonly layouts: DaemonLayouts;
  /** The plugins' declared fragments, held off the address until their one taker comes (S3). */
  readonly address: AddressTaker;
  /** Values carried in memory to a plugin's own screen (S3). */
  readonly handOffs: HandOffs;
  /** Every plugin's device views, mounted once each at the frame root (S3). */
  readonly deviceViews: readonly RegisteredDeviceView[];
  /** Every plugin's top-chrome indicators (the phone title bar and the side bar's top row). */
  readonly indicators: readonly RegisteredIndicator[];
  /** Taps the worker asked this page to open, held until the router is up and routed in the app (S6). */
  readonly notificationOpens: NotificationOpenInbox | undefined;
  /** Links tapped with the installed app open, held until the router is up and opened in the app (S3). */
  readonly launchLinks: LaunchInbox | undefined;
  /** Every plugin's background views, mounted once per paired daemon where the plugin may run (S5). */
  readonly backgroundViews: readonly RegisteredBackgroundView[];
  /** The device-level panels (`device.settings`, `nav`) the halves gave views for (S4). */
  readonly #devicePanels: Readonly<Record<DevicePanelSlot, ReadonlyMap<string, RegisteredDevicePanel>>>;
  readonly #navBadges: readonly RegisteredNavBadge[];
  readonly #refuseds: ReturnType<typeof registeredRefuseds>;
  readonly #introducers: ReturnType<typeof registeredIntroducers>;
  readonly #links: ReturnType<typeof registeredLinkProvider>;
  readonly #addressBrowser: AddressBrowser | undefined;
  readonly #listeners = new Set<() => void>();
  #version = 0;
  /** Every daemon's signed plugin list, what each entry resolved to, and the wall its fetched halves run behind (`loading/`). */
  readonly loading: LoadingHub;
  /** The one place a plugin's P3 hooks (menus, post-processing, overlays) are asked, each with a time limit. */
  readonly hooks = new HookBus();
  /** The one machine this device lets change the whole app (an overlay, a layout), and its plugin-layout switch. */
  readonly home: HomeMachine;

  readonly #openingGraceMs: number | undefined;
  readonly #quiet: QuietBook;
  readonly #quietTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(options: ShellRuntimeOptions) {
    this.#shape = options.shape ?? new ShapeMemory(options.daemons.store);
    this.#held = options.held ?? undefined;
    this.#openingGraceMs = options.openingGraceMs;
    this.#drafts = options.drafts;
    this.#syncPorts = options.sync ?? undefined;
    this.#grants = new GrantsCache(
      () => {
        this.#changed();
        for (const [daemon, sync] of this.#syncs) sync.fleetUse(this.#grants.authority(daemon, 'fleet', 'use'));
      },
      (daemon, rows, asked) => {
        const connection = this.#connections.get(daemon);
        const inventory = connection?.kind === 'connected' ? connection.client.inventory : undefined;
        if (inventory?.kind === 'unreadable' && inventory.versionUnsupported === true) return;
        // A grants read that failed while the plugin list got no answer either (a daemon restarting, a timeout) is the same
        // silence: `ShapeMemory` keeps both lists through it, so it must not forget the grants one answer earlier. While the list is
        // being asked again there is none (`undefined`): then only a read that was never sent is silence, a real answer counts.
        if (rows === undefined && (inventory === undefined ? !asked : saidNothing(inventory))) return;
        const device = this.daemons.get(daemon)?.deviceId;
        if (device !== undefined) this.#shape?.saveGrants(daemon, device, rows);
      },
    );
    // A slow link is told to the release worker, and a link that came back is not waited for (`retryReads`).
    startNoWaitSync(globalThis.navigator?.serviceWorker);
    globalThis.addEventListener?.('online', () => this.retryReads());
    this.appVersion = options.appVersion;
    this.appBuild = options.appBuild ?? BUILD_TIME;
    this.surfaces = options.surfaces;
    this.byId = indexSurfaces(options.surfaces);
    this.daemons = options.daemons;
    this.home = new HomeMachine(options.homeStorage ?? null, () =>
      options.daemons.snapshot().daemons.map(paired => paired.daemon),
    );
    // A machine unpaired or revoked takes its home choice with it, even while nothing is drawing the home machine.
    options.daemons.subscribe(() => this.home.get());
    this.#connect = options.connect;
    this.#activation = options.personActing ?? browserActivation;
    this.#now = options.now ?? Date.now;
    this.#quiet = new QuietBook(this.#now, options.quietGraceMs);
    this.#watchSight();
    this.#passkey = options.passkey ?? (() => undefined);
    this.#daemonless = options.daemonless ?? { views: new Map(), location: () => '' };
    this.#halves = new HalfCache(
      this.byId,
      (daemon, id, origin) => this.#clientFor(daemon, id, origin),
      (daemon, id) => this.standing(daemon, id),
    );
    this.layouts = new DaemonLayouts(this);
    const sessionCrypto = options.loading?.crypto ?? new WebCryptoRelayCrypto();
    this.loading = new LoadingHub({
      resolver: {
        bundled: bundledHashes(options.surfaces),
        versions: new Map(options.surfaces.map(entry => [entry.id, entry.manifest.version])),
        shipped: takenNames(options.surfaces),
        isSecurityPath,
        cache: options.loading?.cache ?? new IndexedDbHalfStore(globalThis.indexedDB, this.#now),
        sha256Hex: async bytes => toHex(await sessionCrypto.sha256(bytes)),
      },
      verify: (daemon, body) => verifyPluginList(body, daemon, sessionCrypto),
    });
    this.loading.subscribe(() => this.#changed());
    const screens = viewsOf(options.surfaces).screens;
    const screenOf = (plugin: string, screen: string) => screens.get(`${plugin}.${screen}`);
    this.#addressBrowser = options.address;
    this.notificationOpens = options.notificationOpens;
    this.launchLinks = options.launchLinks;
    this.address = new AddressTaker(registeredFragments(options.surfaces, screenOf), options.address, options.clock);
    this.handOffs = new HandOffs(screenOf, options.clock ?? REAL_CLOCK);
    this.deviceViews = registeredDeviceViews(options.surfaces);
    this.indicators = registeredIndicators(options.surfaces);
    this.backgroundViews = registeredBackgroundViews(options.surfaces);
    this.#devicePanels = {
      'device.settings': registeredDevicePanels(options.surfaces, 'device.settings'),
      nav: registeredDevicePanels(options.surfaces, 'nav'),
    };
    this.#navBadges = registeredNavBadges(options.surfaces);
    this.#links = registeredLinkProvider(options.surfaces);
    this.#routes = new Map(
      options.surfaces.flatMap(entry => entry.manifest.actions?.routes ?? []).map(route => [route.key, route]),
    );
    // A page that comes back to the screen re-reads its grants, and may have slept through the link coming back (a hidden
    // tab's timers are slowed to a minute): every machine whose feed is not live is dialled now (`retryReads`).
    options.onVisible?.(() => {
      this.#grants.refreshAll();
      this.retryReads();
    });
    const forgets = registeredForgets(options.surfaces);
    // S12: once per unpair, after the device key and the paired record are gone; one plugin's failure costs only itself.
    this.daemons.onUnpaired(daemon => {
      for (const { forget } of forgets) {
        try {
          void Promise.resolve(forget(daemon)).catch(() => undefined);
        } catch {
          // a plugin whose forget throws still leaves the others to run
        }
      }
    });
    this.#refuseds = registeredRefuseds(options.surfaces);
    this.#introducers = registeredIntroducers(options.surfaces);
    this.daemons.registerCache({ clearDaemon: daemon => this.#drop(daemon) });
    this.daemons.subscribe(() => this.#changed());
  }

  /**
   * The address moved inside this document (the router pushed or replaced an entry, or Back/Forward): the declared
   * fragments are read again, and a hand-off waiting for a screen not drawn there is dropped.
   */
  addressChanged = (): void => {
    this.address.read();
    const pathname = this.#addressBrowser?.location.pathname;
    if (pathname !== undefined) this.handOffs.navigated(pathname);
  };

  /** A number that changes on every runtime change: the React snapshot. */
  version = (): number => this.#version;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  titleOf = (id: string): string => this.byId.get(id)?.title ?? id;

  /**
   * THE ON-SCREEN OVERRIDE (S10, MA6): the machine a daemon-less screen's chooser handed out counts as the machine on
   * screen, so its reads are not left waiting. It is held here and handed to `PasskeyMount`, the only caller of
   * `focus`. `choose` answers a release that clears the override ONLY if it is still that choice's own, so a second
   * chooser is never cleared by the first. Setting or releasing re-renders the frame (R3 n3).
   */
  readonly passkeyOnScreen = {
    choose: (daemon: string): (() => void) => {
      const mine = { daemon };
      this.#chosenOnScreen = mine;
      this.#changed();
      return () => {
        if (this.#chosenOnScreen !== mine) return;
        this.#chosenOnScreen = undefined;
        this.#changed();
      };
    },
    chosen: (): string | undefined => this.#chosenOnScreen?.daemon,
  };

  /** The one passkey provision (the handler and its prompts), or `undefined` when Access gave none. */
  passkey(): PasskeyProvision | undefined {
    return this.#passkey();
  }

  /** A plugin's daemon-less screen, or `undefined` when it gave none. Nothing about a daemon is read to find it. */
  daemonlessView(plugin: string, screen: string): View<DaemonlessScreenProps> | undefined {
    return this.#daemonless.views.get(`${plugin}.${screen}`);
  }

  /** The address this tab was opened at, fragment included: for a daemon-less screen to take what it needs once. */
  location = (): string => this.#daemonless.location();

  /** The connection to a daemon, opening it on first ask. */
  connection(daemon: string): Connection {
    const known = this.#connections.get(daemon);
    if (known !== undefined) return known;
    const paired = this.daemons.get(daemon);
    if (paired === undefined) return { kind: 'unreachable' };
    const connecting: Connection = { kind: 'connecting' };
    this.#connections.set(daemon, connecting);
    this.#noteQuiet(daemon);
    void this.#open(paired, connecting);
    return connecting;
  }

  standing(daemon: string, packageId: string): Standing {
    const connection = this.connection(daemon);
    if (connection.kind !== 'connected') return { state: 'blocked', reason: 'unread' };
    return connection.client.standing(packageId);
  }

  /**
   * THE ONE ANSWER to "is this surface on" for what the owner is OFFERED (nav, settings tabs, the destination finder,
   * device panels): the compiled surfaces minus those a daemon's inventory reports `off` (it reads the inventory; no
   * second list). With `daemon`, that machine's say; without, a surface stays while ANY paired machine has it on. Only a
   * positive `off` hides: unread, a different build or a refusal keeps it, so nothing blinks away while a machine
   * answers. A deep link still reaches an off surface and says so (`blockedLine`). Opens no connection.
   *
   * SIMPLE MODE: a chat-set plugin that asks (`simpleModeUi: 'hidden'`) is listed WITHOUT its `ui` when every machine asked
   * about says it runs in simple mode (`hidesUi`), so no slot, route, settings tab or panel of it is offered; the plugin
   * itself stays listed and running (its client and shell parts are what pairing and the carriers need). Unread machines hide nothing.
   */
  listedSurfaces(daemon?: string): readonly SurfaceEntry[] {
    const ids = daemon === undefined ? this.daemons.snapshot().daemons.map(paired => paired.daemon) : [daemon];
    if (ids.length === 0) return this.surfaces;
    const off = (machine: string, id: string): boolean => this.pluginOff(machine, id);
    const hidden = (machine: string, entry: SurfaceEntry): boolean => {
      const connection = this.#connections.get(machine);
      return connection?.kind === 'connected' && hidesUi(entry, connection.client.inventory);
    };
    return this.surfaces
      .filter(entry => ids.some(machine => !off(machine, entry.id)))
      .map(entry => (ids.every(machine => hidden(machine, entry)) ? withoutUi(entry) : entry));
  }

  /**
   * Whether `daemon` POSITIVELY says `packageId` is off (it answered, and the plugin list names it off). A machine that is only quiet (lost
   * signal, reconnecting, not yet read) is not off: nothing is taken out for it.
   */
  pluginOff(daemon: string, packageId: string): boolean {
    const connection = this.#connections.get(daemon);
    if (connection?.kind !== 'connected') return false;
    const standing = connection.client.standing(packageId);
    return standing.state === 'blocked' && standing.reason === 'off';
  }

  /**
   * Whether `packageId` is closed on `daemon` because this app and the computer are different builds, while the computer itself is open: then the
   * one line at the top of the page (`shell/behind-bar.tsx`) names it and holds the press that ends it.
   */
  partClosed(daemon: string, packageId: string): boolean {
    const connection = this.#connections.get(daemon);
    if (connection?.kind !== 'connected' || this.wholeDaemonLine(daemon) !== undefined) return false;
    const standing = connection.client.standing(packageId);
    return standing.state === 'blocked' && standing.reason === 'different';
  }

  /** Whether `daemon` says it runs in simple mode and `packageId` asked to show none of its UI there (`hidesUi`): a deep link does not bring it back. */
  uiHidden(daemon: string, packageId: string): boolean {
    const connection = this.#connections.get(daemon);
    const entry = this.byId.get(packageId);
    return connection?.kind === 'connected' && entry !== undefined && hidesUi(entry, connection.client.inventory);
  }

  /** The pull request `daemon` says it is a TRY build for (`GET /v1/health`), or `undefined` when it is an ordinary daemon. */
  tryInstanceOf(daemon: string): number | undefined {
    const connection = this.#connections.get(daemon);
    return connection?.kind === 'connected' ? connection.client.tryInstanceFor(daemon) : undefined;
  }

  /** The kind of TEST instance `daemon` says it is (`GET /v1/health`), or `undefined` for an ordinary daemon or one not read yet. */
  testInstanceOf(daemon: string): TestInstanceKind | undefined {
    const connection = this.#connections.get(daemon);
    return connection?.kind === 'connected' ? connection.client.testInstanceFor(daemon) : undefined;
  }

  remedy(daemon: string): Remedy {
    const connection = this.#connections.get(daemon);
    const client = connection?.kind === 'connected' ? connection.client : undefined;
    return remedyFor(
      { version: this.appVersion, build: this.appBuild },
      client?.daemonVersion === undefined ? undefined : { version: client.daemonVersion, build: client.daemonBuild },
    );
  }

  /**
   * How this app's build stands against `daemon`'s: `remedy` is the one compare (`remedyFor`), `unstamped` says that
   * neither side carries a build stamp (two source runs), where `remedy` cannot tell which is older.
   */
  buildStanding(daemon: string): BuildStanding {
    const connection = this.#connections.get(daemon);
    const unstamped =
      this.appBuild === 0 && (connection?.kind === 'connected' ? connection.client.daemonBuild : undefined) === 0;
    return { remedy: this.remedy(daemon), unstamped };
  }

  /** The full-screen sentence when nothing may run on this daemon, else `undefined`. */
  wholeDaemonLine(daemon: string): string | undefined {
    const connection = this.#connections.get(daemon);
    if (connection?.kind === 'refused') return DEVICE_NOT_ACCEPTED_SENTENCE;
    if (connection?.kind !== 'connected') return undefined;
    const inventory = connection.client.inventory;
    if (inventory === undefined) return undefined;
    const kernel = connection.client.standing('kernel');
    if (inventory.kind === 'read' && !(kernel.state === 'blocked' && kernel.reason === 'core')) return undefined;
    // A Ferretry 4 daemon has no plugin list at all: it is told as that, never as a read that will be tried again.
    if (connection.client.isFerretryFour) return FERRETRY_FOUR_SENTENCE;
    // A list that could not be read is its own sentence: "reload" is the remedy for a different build, and says nothing
    // true about a read that failed on the way.
    if (inventory.kind === 'unreadable')
      return inventory.refusal === undefined
        ? UNREADABLE_INVENTORY_SENTENCE
        : deviceRefusedSentence(inventory.refusal.reason);
    return wholeDaemonSentence(this.remedy(daemon));
  }

  /** Why {@link wholeDaemonLine} is showing (which core piece, or that the list was unreadable); `undefined` when it is not. */
  wholeDaemonDetail(daemon: string): string | undefined {
    if (this.wholeDaemonLine(daemon) === undefined) return undefined;
    const connection = this.#connections.get(daemon);
    if (connection?.kind !== 'connected') return undefined;
    if (connection.client.isFerretryFour) return FERRETRY_FOUR_DETAIL;
    return wholeDaemonWhy(connection.client.inventory, this.surfaces);
  }

  /**
   * The titles of the parts that are closed because this app and the machine are different builds (`different`) while the rest works. A machine
   * that is closed as a whole (a core piece) has its own full page: none here. Opens no connection.
   */
  partsClosed(daemon: string): readonly string[] {
    return this.surfaces.flatMap(entry => (this.partClosed(daemon, entry.id) ? [this.titleOf(entry.id)] : []));
  }

  /** The one line a blocked package shows on this daemon, or `undefined` when it may run. */
  blockedLine(daemon: string, packageId: string): string | undefined {
    const connection = this.connection(daemon);
    if (connection.kind === 'unreachable') return 'This device cannot reach this daemon yet.';
    if (connection.kind === 'refused') return DEVICE_NOT_ACCEPTED_SENTENCE;
    return blockedLine(this.titleOf(packageId), this.standing(daemon, packageId), this.remedy(daemon), this.titleOf);
  }

  /**
   * Whether the one reason a package cannot draw yet is that this daemon has not answered: its connection is still
   * opening or its plugin list is unread. A wait, not a verdict — the shell shows it as a loader, not as a sentence.
   */
  waiting(daemon: string, packageId: string): boolean {
    const connection = this.connection(daemon);
    if (connection.kind === 'unreachable' || connection.kind === 'refused') return false;
    const standing = this.standing(daemon, packageId);
    return standing.state === 'blocked' && standing.reason === 'unread';
  }

  /** A package's built half on this daemon, only once it is allowed there (no plugin code starts before). */
  half(daemon: string, packageId: string): BuiltHalf | undefined {
    if (this.standing(daemon, packageId).state !== 'allowed') return undefined;
    return this.#halves.get(daemon, packageId);
  }

  /** The machine's one Device Sync, or `undefined` while it is not connected or none was configured. */
  deviceSync(daemon: string): DeviceSync | undefined {
    return this.#syncs.get(daemon);
  }

  /**
   * The value the ONE provider of app hook `name` gives on this daemon (`shell/app-hooks.ts`), built over the client
   * that provider's half is built with, only once that provider is allowed there; `undefined` otherwise, and when no
   * half or more than one provides it. With `from`, the value only when that plugin IS the one provider: a shared
   * action (`<provider>.<action>`) read from anywhere else is nobody's.
   */
  appHook(daemon: string, name: string, from?: string): unknown {
    const providers = appHookProviders(this.surfaces, name);
    const only = providers.length === 1 ? providers[0] : undefined;
    if (only === undefined || (from !== undefined && only.plugin !== from)) return undefined;
    const client = this.#halves.client(daemon, only.plugin);
    if (client === undefined) return undefined;
    return this.#hooks.get(daemon, only.plugin, name, client, only.provide, () => this.deviceSync(daemon));
  }

  /**
   * What one plugin's half gives for the settings it declares (`shell.settings`, `setting-bindings.ts`), built once over its
   * own guarded client. Empty while it may not run on that machine, when it gives none, or when its factory threw.
   */
  settingBindings(daemon: string, plugin: string): Readonly<Record<string, SettingBinding>> {
    const provide = registeredSettingBindings(this.surfaces, plugin);
    const client = provide === undefined ? undefined : this.#halves.client(daemon, plugin);
    if (provide === undefined || client === undefined) return NO_BINDINGS;
    const built = this.#hooks.get(daemon, plugin, 'settings', client, provide, () => this.deviceSync(daemon));
    return typeof built === 'object' && built !== null
      ? (built as Readonly<Record<string, SettingBinding>>)
      : NO_BINDINGS;
  }

  /**
   * A notification of this machine was tapped and routed (S6): tells each plugin that asked (`notificationOpened`), over
   * its OWN guarded client, only where it is allowed. A plugin's failure costs only itself.
   *
   * FIRES ONLY FOR A MACHINE THAT IS ALREADY CONNECTED: a plugin whose client does not exist yet (the machine is still
   * connecting, is refused, or was unpaired) is skipped, not held, so a tap that cold-starts the app does not reach a
   * plugin whose machine has not connected by then (declared in `ports-pending.json`).
   */
  notificationOpened(daemon: string, tap: { readonly url: string; readonly tag?: string }): void {
    for (const { plugin, opened } of registeredNotificationOpened(this.surfaces)) {
      const client = this.client(daemon, plugin);
      if (client === undefined) continue;
      try {
        void Promise.resolve(opened({ client, daemon }, tap)).catch(() => undefined);
      } catch {
        // one plugin's failure never stops the next
      }
    }
  }

  /**
   * The guarded client one package talks through on a daemon, from THE ONE CLIENT CACHE (`HalfCache`), only while it
   * is allowed there: the client its half is built with, the same object for as long as that connection lives (a
   * reconnect keeps it), so a watcher can tell a replaced client from the one it holds. Shell-internal: no hook hands a
   * package id in; plugins reach their own client through their views and `reach` (S2).
   */
  client(daemon: string, packageId: string, origin: ClientOrigin = 'ordinary'): ShellPluginClient | undefined {
    return this.#halves.client(daemon, packageId, origin);
  }

  /**
   * The client the passkey prompt confirms over. A machine of another build blocks Access, yet the press on its update asks for a
   * passkey: then it is the client that lets the frozen routes through and nothing else (`client/frozen-routes.ts`).
   */
  passkeyClient(daemon: string, packageId: string): ShellPluginClient | undefined {
    return this.client(daemon, packageId) ?? this.#clientFor(daemon, packageId, 'ordinary');
  }

  /**
   * One plugin's reader of its own rows on every paired daemon (S2), per client origin: the identity context hands it
   * out (`plugin-identity.tsx`), never a hook that takes a package id.
   */
  reach(plugin: string, origin: ClientOrigin): PluginReach {
    return this.#reach.reach(plugin, origin);
  }

  /** A plugin's device-level panel for `slot` (no daemon, no client), or `undefined` when it gave none (S4). */
  devicePanel(slot: DevicePanelSlot, plugin: string, id: string): RegisteredDevicePanel | undefined {
    return this.#devicePanels[slot].get(`${plugin}.${id}`);
  }

  /**
   * The nav-badge providers of one plugin's screen, one per paired daemon where the plugin is ALLOWED (S4, MA5): built
   * EAGERLY over that daemon's cache client — the half need not be built (R3 m8) — so a machine never opened still counts.
   * A blocked, paused or unread machine has no client and a skeleton half has no provider; a locked machine adds 0.
   *
   * The client is the BACKGROUND-origin entry (R1 m5): a badge is built at app open for every machine while none is on
   * screen and nobody pressed anything, so a provider that sends more than a read must never raise a passkey prompt for
   * a machine the person is not looking at. It waits for the unlock instead, as a background view does.
   */
  navBadges(plugin: string, screen: string): readonly NavBadge[] {
    const registered = this.#navBadges.find(each => each.plugin === plugin && each.screen === screen);
    if (registered === undefined) return [];
    const badges: NavBadge[] = [];
    for (const paired of this.daemons.snapshot().daemons) {
      if (this.#grants.isLocked(paired.daemon)) continue;
      const client = this.#halves.client(paired.daemon, plugin, 'background');
      if (client === undefined) continue;
      const built = this.#hooks.get(paired.daemon, plugin, `nav-badge:${screen}`, client, registered.provide);
      if (typeof (built as Partial<NavBadge> | undefined)?.count === 'function') badges.push(built as NavBadge);
    }
    return badges;
  }

  /** Bottom-bar sources on every allowed, unlocked machine; a failed factory adds no links. */
  navShortcuts(): readonly { readonly key: string; readonly source: NavShortcutsSource }[] {
    const sources: { readonly key: string; readonly source: NavShortcutsSource }[] = [];
    for (const { plugin, provide } of registeredNavShortcuts(this.surfaces)) {
      for (const { daemon } of this.daemons.snapshot().daemons) {
        if (this.#grants.isLocked(daemon)) continue;
        const client = this.#halves.client(daemon, plugin, 'background');
        if (client === undefined) continue;
        const source = this.#hooks.get(daemon, plugin, 'nav-shortcuts', client, provide) as
          | Partial<NavShortcutsSource>
          | undefined;
        if (typeof source?.subscribe === 'function' && typeof source.snapshot === 'function') {
          sources.push({ key: `${daemon}/${plugin}`, source: source as NavShortcutsSource });
        }
      }
    }
    return sources;
  }

  /**
   * What Browsers provides for one machine (`shell.links`, S7), built over Browsers' own client there once it is allowed
   * on that machine: where a link opens, and the sheet. `undefined` when no one provides it, Browsers is not allowed
   * there, or the provider threw — a link then opens as the native default.
   */
  linkProvision(daemon: string): LinkProvision | undefined {
    const provider = this.#links;
    if (provider === undefined) return undefined;
    const client = this.#halves.client(daemon, provider.plugin);
    if (client === undefined) return undefined;
    const built = this.#hooks.get(daemon, provider.plugin, 'links', client, provider.provide) as
      | Partial<LinkProvision>
      | undefined;
    return typeof built?.activate === 'function' &&
      typeof built.open === 'function' &&
      typeof built.destination === 'function'
      ? (built as LinkProvision)
      : undefined;
  }

  /** The device came back online: every machine whose plugin list is unreadable asks again now, not after its backoff. */
  retryReads(): void {
    for (const connection of this.#connections.values())
      if (connection.kind === 'connected') connection.client.retryNow();
  }

  /** The plugin that provides link behaviour (S7), or `undefined` when none does. */
  linkProvider(): string | undefined {
    return this.#links?.plugin;
  }

  /** Whether this machine's grants read answered "unlock first" (S1's `locked`). */
  isLocked(daemon: string): boolean {
    return this.#grants.isLocked(daemon);
  }

  /** What a reach row of this daemon was read from besides its own fields: its inventory and its grants answer. */
  stampOf(daemon: string): readonly unknown[] {
    const connection = this.#connections.get(daemon);
    return [connection?.kind === 'connected' ? connection.client.inventory : undefined, this.#grants.stateOf(daemon)];
  }

  /** Whether the daemon's event feed is live (a view's `online`). */
  online(daemon: string): boolean {
    const connection = this.#connections.get(daemon);
    if (connection?.kind !== 'connected') return false;
    // A LOCKED machine is reachable (A555 r7): it answered, and refuses its live feed (`GET /v1/bus` is not
    // unlock-exempt) only until the unlock. A 401 is not a lost connection, so it never reads "Offline".
    // So is one whose relay has no place left for this page: it answers the other pages.
    return (
      connection.client.feedLive ||
      this.isLocked(daemon) ||
      connection.client.unaskedNeed()?.kind === 'unlock' ||
      this.crowded(daemon)
    );
  }

  /** Whether this machine was away when the page opened, and still is: the page draws only what this device kept of it. */
  openedAway(daemon: string): boolean {
    const connection = this.#connections.get(daemon);
    return connection?.kind === 'connected' && connection.client.away;
  }

  /** Whether too many pages of this machine are open for this one to have its requests, news and rows. */
  crowded(daemon: string): boolean {
    const connection = this.#connections.get(daemon);
    return connection?.kind === 'connected' && connection.transport.crowded?.() === true;
  }

  /** What this device may do with (capability, axis) on this daemon, from the one grants cache. */
  authority(daemon: string, capability: CapabilityName, axis: Axis): Authority {
    return this.#grants.authority(daemon, capability, axis);
  }

  /**
   * The authority of a route a compiled manifest declares: `not-granted` from the descriptor alone for an
   * `admin-token` route (a paired device's class is never one); the machine's unlock or first read for a route no
   * capability governs; the grants row for a governed one. An undeclared route is `unknown`, never `open`.
   */
  authorityOf(daemon: string, route: string): Authority {
    const declared = this.#routes.get(route);
    if (declared === undefined) return UNKNOWN;
    if (declared.minimum === 'admin-token') return NOT_GRANTED;
    const demand = declared.capability;
    if (demand !== undefined) return this.#grants.authority(daemon, demand.capability, demand.axis);
    const machine = this.#grants.authority(daemon, 'fleet', 'use');
    return machine.kind === 'unknown' || machine.kind === 'locked' ? machine : OPEN;
  }

  /** THE one locked set (R3 m5): every machine whose grants read answered "unlock first". */
  lockedDaemons(): readonly string[] {
    return this.#grants.locked();
  }

  /**
   * The person's explicit unlock of one machine (a press, never on mount): the handler's own `confirm` with origin
   * `explicit`, which asks at once and settles that machine's waiting reads. It does NOT move the passkey's focus —
   * only `PasskeyMount` does (MA6). A `true` re-reads that machine's grants.
   */
  async unlock(daemon: string): Promise<boolean> {
    const handler = this.#passkey()?.handler;
    const paired = this.daemons.get(daemon);
    if (handler === undefined || paired === undefined) return false;
    let confirmed: boolean;
    try {
      confirmed = (await handler.confirm(paired, { kind: 'unlock' }, 'explicit')) === true;
    } catch {
      confirmed = false;
    }
    if (confirmed) this.noteConfirmed(daemon);
    return confirmed;
  }

  /** A press on one machine: on a `locked` machine the unlock comes first, and a dismissed one runs nothing. */
  async press<T>(daemon: string, act: () => Promise<T>): Promise<T | undefined> {
    if (this.#grants.isLocked(daemon) && !(await this.unlock(daemon))) return undefined;
    return await act();
  }

  /**
   * The passkey this machine refused a read NOBODY CAUSED for (A555 r7), until it is confirmed: no prompt opened for it,
   * so the shell offers one press (`passkey-bar.tsx`). `undefined` when nothing waits, or the machine is not connected.
   */
  unaskedNeed(daemon: string): PasskeyNeed | undefined {
    const connection = this.#connections.get(daemon);
    if (connection?.kind !== 'connected') return undefined;
    // A machine whose list names nothing offers no Gate either: the press would confirm nothing (`machine-stop.ts` says what helps).
    const { inventory } = connection.client;
    if (inventory?.kind === 'unreadable' && inventory.empty === true) return undefined;
    return connection.client.unaskedNeed();
  }

  /**
   * The person's press for that passkey: the ONE prompt, asked as theirs (`explicit`), with "Add a passkey" in it for a
   * device that holds none. Confirmed, the machine's views are built again ONCE, so every read the page made without it
   * is made again with it — a view that read once on mount has no other way to learn the refusal is gone.
   */
  async confirmUnasked(daemon: string): Promise<boolean> {
    const need = this.unaskedNeed(daemon);
    const handler = this.#passkey()?.handler;
    const paired = this.daemons.get(daemon);
    if (need === undefined || handler === undefined || paired === undefined) return false;
    let confirmed: boolean;
    try {
      confirmed = (await handler.confirm(paired, need, 'explicit')) === true;
    } catch {
      confirmed = false;
    }
    if (!confirmed) return false;
    this.noteConfirmed(daemon);
    this.#halves.clearDaemon(daemon);
    this.#hooks.clearDaemon(daemon);
    this.#changed();
    return true;
  }

  /**
   * The page just changed (`passkey-bar.tsx`, on every navigation): for a few seconds the reads the new page makes are
   * the page's, not the click's, so none of them opens the passkey prompt — "Not now" on the pair screen, then Home.
   */
  noteNavigation(): void {
    this.#navigatedAt = this.#now();
  }

  /** A person is pressing something, and it is not the navigation that just opened this page (A555 r7). */
  #personActing(): boolean {
    return this.#activation() && this.#now() - this.#navigatedAt > NAVIGATION_GRACE_MS;
  }

  /** A confirm the shell forwarded for this machine outside a client's pause (`usePasskeyAsk`): re-read its grants. */
  noteConfirmed(daemon: string): void {
    const connection = this.#connections.get(daemon);
    if (connection?.kind === 'connected') connection.client.noteConfirmed();
  }

  /** Where a per-daemon view of this daemon is drawn: the same object until the runtime next changes. */
  place(daemon: string): ViewPlace {
    const version = this.#version;
    const known = this.#places.get(daemon);
    if (known !== undefined && known.version === version) return known.place;
    const paired = this.daemons.get(daemon);
    const place: ViewPlace = {
      daemon,
      machine: paired === undefined ? daemon : daemonTitle(paired),
      online: this.online(daemon),
      authority: (capability, axis) => this.authority(daemon, capability, axis),
      authorityOf: route => this.authorityOf(daemon, route),
      press: act => this.press(daemon, act),
    };
    this.#places.set(daemon, { version, place });
    return place;
  }

  async #open(paired: PairedDaemon, connecting: Connection): Promise<void> {
    let transport: DaemonTransport | undefined;
    try {
      transport = await this.#connect(paired);
    } catch {
      transport = undefined;
    }
    // A connection that finishes opening into an entry nobody holds any more (the daemon was unpaired, or unpaired and
    // paired again, while it dialled) is closed, not installed (R568): nothing would ever drop it again.
    if (this.#connections.get(paired.daemon) !== connecting) {
      transport?.close?.();
      return;
    }
    if (transport === undefined) {
      this.#connections.set(paired.daemon, { kind: 'unreachable' });
      this.#changed();
      return;
    }
    const handler = this.#passkey()?.handler;
    const remembered = this.#shape?.read(paired.daemon, paired.deviceId) ?? {};
    const client = new DaemonClient({
      transport,
      identity: paired.daemon,
      ...(remembered.inventory === undefined ? {} : { remembered: remembered.inventory }),
      onRead: inventory => this.#shape?.saveInventory(paired.daemon, paired.deviceId, inventory),
      surfaces: this.surfaces,
      ...(handler === undefined ? {} : { passkey: { daemon: paired, handler } }),
      learnName: name => this.daemons.learnMachine(paired.daemon, name),
      ...(this.#held === undefined ? {} : { heldStore: this.#held.for(paired.daemon) }),
      personActing: () => this.#personActing(),
      ...(this.#openingGraceMs === undefined ? {} : { openingGraceMs: this.#openingGraceMs }),
    });
    if (this.#syncPorts !== undefined) {
      void this.#syncs.get(paired.daemon)?.dispose();
      this.#syncs.set(
        paired.daemon,
        deviceSyncOver(this.#syncPorts, paired.daemon, client, this.#held?.for(paired.daemon), () =>
          this.confirmUnasked(paired.daemon),
        ),
      );
    }
    // An inventory change (start, a reconnect, `kernel.plugins-changed`) rebuilds the halves and hooks ONLY when some
    // package's standing moved: a re-read that answered the same keeps them, so no view remounts (a rebuilt half is a
    // new component type to React). The clients stay either way. It is also a re-read trigger for the machine's
    // grants, the first read included.
    this.#grants.attach(paired.daemon, client, remembered.inventory === undefined ? undefined : remembered.grants);
    // A read nobody caused was refused for a passkey, or the confirm cleared it: the press the shell offers moves.
    client.onUnasked(() => {
      this.#changed();
      this.#syncs.get(paired.daemon)?.unlocked(client.unaskedNeed() === undefined);
    });
    // Seeded from what the client draws NOW (the remembered list, or unread): the first live answer that says the same
    // keeps every half and hook the first draw built, so a reload that changed nothing remounts nothing.
    let drawnStandings = standingsKey(this.surfaces, id => client.standing(id));
    // The standing the held reads were written under: the REMEMBERED list's, whether or not the client may draw from it.
    // A plugin on another build than this app (`different`: an update on one side) is not drawn from memory, so the client
    // seeds `unread`; that first answer is no change for what is held, or every open would wipe the store. With nothing
    // remembered the standing is unknown, and the first answer wipes.
    const rememberedStandings =
      remembered.inventory === undefined ? undefined : standings(remembered.inventory, this.surfaces);
    let heldStandings: string | undefined =
      rememberedStandings === undefined
        ? undefined
        : standingsKey(this.surfaces, id => rememberedStandings.get(id) ?? { state: 'blocked', reason: 'missing' });
    // THE DAEMON'S SIGNED PLUGIN LIST (`loading/`): read after every inventory answer (the first included, so no plugin
    // code starts before the bootstrap read), and again when the daemon says it changed.
    // A daemon blocked whole (a core contract this app cannot use) is asked nothing but its inventory and version: no list.
    // Read LIVE at the loader's read boundary too, so a refresh queued before the block was learned never asks it.
    const blockedWhole = (): boolean => {
      const kernel = client.standing('kernel');
      return kernel.state === 'blocked' && kernel.reason === 'core';
    };
    this.loading.attach(paired.daemon, {
      mayReadList: () => !blockedWhole(),
      readList: () => client.readPluginList(),
      readHalf: url => client.readClientHalf(url),
      running: ids => client.setFetched(ids),
      port: client.fetchedPort(),
      compiled: entry =>
        compiledAccess(
          entry,
          this.surfaces,
          client.forPackage(entry.id, { origin: this.#personActing() ? 'ordinary' : 'background' }),
        ),
      onListChanged: listener => client.forPackage('plugin-host').subscribe(PluginListChanged, () => listener()),
    });
    let listWaits = false;
    client.onChange(() => {
      if (blockedWhole()) {
        // A daemon blocked whole is asked nothing more, and no fetched half may send a frame through it.
        client.setFetched([]);
      } else if (!saidNothing(client.inventory)) {
        const loader = this.loading.loaderOf(paired.daemon);
        // THE FIRST LIST OF A PAGE GOES LAST: it is by far the largest answer of an opening page, and nothing it names runs yet.
        // A later one (a reconnect) goes at once: it may take away what runs now.
        if (loader?.snapshot.status !== 'unread') void loader?.refresh();
        else if (!listWaits) {
          listWaits = true;
          void client.firstAnswers().then(() => {
            listWaits = false;
            if (this.loading.loaderOf(paired.daemon) === loader) void loader.refresh();
          });
        }
      }
      const live = standingsKey(this.surfaces, id => client.standing(id));
      // A read that got no answer (a daemon restarting) says nothing about any plugin: what is held stays, and the next
      // real answer is compared with the last one.
      if (!saidNothing(client.inventory) && live !== heldStandings) {
        heldStandings = live;
        // What a plugin was allowed to say may have narrowed: nothing it said before is drawn again. The whole store goes.
        this.#kept.get(paired.daemon)?.forget();
        void this.#held?.for(paired.daemon).wipe();
      }
      if (live !== drawnStandings) {
        drawnStandings = live;
        this.#syncs.get(paired.daemon)?.standingChanged();
        this.#halves.clearDaemon(paired.daemon);
        this.#hooks.clearDaemon(paired.daemon);
      }
      this.#grants.refresh(paired.daemon);
      this.#changed();
    });
    // The version the health read learned arrives beside the list, not before it: the shell draws what it now says.
    client.onVersion(() => this.#changed());
    client.onAway(() => this.#changed());
    // A sealed session-end refused this device (S12). Keep the pairing and its key until the person removes it;
    // this page stops dialling and offers "Pair again". A reload asks the daemon again.
    client.onRefused(why => {
      const held = this.#connections.get(paired.daemon);
      if (held?.kind === 'connected' && held.client === client) this.#refuse(paired.daemon, held, why);
    });
    // The feed coming back is a re-read trigger; every change of it re-renders the views' `online`.
    client.onFeedLive(live => {
      if (live) this.#grants.refresh(paired.daemon);
      this.#changed();
    });
    transport.onCrowded?.(() => this.#changed());
    // Best effort: the handler's own change (a prompt settled) re-reads the machines that wait on their unlock.
    if (handler !== undefined && !this.#handlerWatched) {
      this.#handlerWatched = true;
      handler.subscribe(() => this.#grants.refreshLocked());
    }
    this.#connections.set(paired.daemon, { kind: 'connected', client, transport });
    // Before the first read is sent: it may travel a carrier that has to be asked for, and it is what decides which views are drawn.
    for (const { plugin, introducer } of this.#introducers) {
      const own = this.#clientFor(paired.daemon, plugin, 'background');
      if (own === undefined) continue;
      try {
        introducer({ daemon: paired.daemon, client: own });
      } catch {
        // the carriers that need no introduction still reach the machine
      }
    }
    this.#changed();
    await client.start();
  }

  #keptOf(daemon: string): KeptAnswers {
    let kept = this.#kept.get(daemon);
    if (kept === undefined) {
      kept = new KeptAnswers(route => {
        const declared = this.#routes.get(route);
        return declared === undefined ? 'never' : keptPlaceOf(route, declared.noStore === true);
      }, this.#held?.for(daemon));
      this.#kept.set(daemon, kept);
    }
    return kept;
  }

  #clientFor(daemon: string, packageId: string, origin: ClientOrigin): ShellPluginClient | undefined {
    const connection = this.#connections.get(daemon);
    if (connection?.kind !== 'connected') return undefined;
    const kept = this.#keptOf(daemon);
    const client = dropAfterWrites(connection.client.forPackage(packageId, { origin }), kept);
    noteClientDaemon(client, daemon);
    noteClientKept(client, kept);
    // Only Ferrets keeps drafts (of its own files): no other plugin is handed the door (a guard against mistakes, not a wall: plugins
    // share the page's origin, `docs/security/held-drafts.md`).
    if (this.#drafts !== undefined && packageId === 'ferrets')
      noteClientDrafts(client, this.#drafts === null ? UNAVAILABLE_DRAFT_DOOR : this.#drafts.door(daemon));
    return client;
  }

  /** Stops dialling a machine this page was refused on (`4403`), keeping its pairing; see {@link DaemonClient.onRefused}. */
  #refuse(daemon: string, held: Extract<Connection, { kind: 'connected' }>, why: RefusedWhy): void {
    held.client.stop();
    held.transport.close?.();
    this.#connections.set(daemon, why === 'replaced' ? { kind: 'refused', replaced: true } : { kind: 'refused' });
    this.#shape?.clear(daemon);
    this.#kept.get(daemon)?.forget();
    // A refusal (`4403`, or "not the daemon paired") is not proof of an unpair, but what this machine said is not drawn again.
    void this.#held?.for(daemon).wipe();
    // Drafts go only when the daemon at the address is not the one paired. A `4403` is a cleartext word a relay can forge
    // (`daemon-client.ts`), so it deletes nothing here: the rows stay sealed, nothing of them is shown (a restore asks the machine
    // first), and an unpair or a new pairing deletes them. Same rule as the held answers (`docs/security/held-answers.md`).
    if (why === 'replaced') void this.#drafts?.forget(daemon);
    void this.#syncs.get(daemon)?.stop();
    this.#grants.drop(daemon);
    this.#places.delete(daemon);
    this.loading.detach(daemon);
    this.#halves.dropDaemon(daemon);
    this.#hooks.clearDaemon(daemon);
    // Whichever read met the refusal, every plugin hears it once: a plugin's own screen may never mount on a refused machine.
    for (const { refused } of this.#refuseds) {
      try {
        void Promise.resolve(refused(daemon)).catch(() => undefined);
      } catch {
        // a plugin whose hook throws still leaves the others to run
      }
    }
    this.#changed();
  }

  /**
   * SINCE WHEN THIS MACHINE HAS NOT ANSWERED (`quiet.ts`), or `undefined` while it answers. `long` once it has lasted past the
   * grace: from then the page stops waiting and says so. A machine refused (`4403`) is not quiet, it was heard.
   */
  quiet(daemon: string): Quiet | undefined {
    this.#noteQuiet(daemon);
    return this.#quiet.of(daemon);
  }

  /** Whether this machine's plugin list has been read (or is remembered) and the machine is not away: pages can draw from it. */
  drawable(daemon: string): boolean {
    const connection = this.#connections.get(daemon);
    return connection?.kind === 'connected' && connection.client.inventory?.kind === 'read';
  }

  /**
   * "Try again" for one machine, without a reload: a live client asks again at once; a dial that never finished or failed is
   * given up and made again. The pairing, its key and everything held stay as they were.
   */
  tryAgain(daemon: string): void {
    const connection = this.#connections.get(daemon);
    if (connection === undefined) return;
    if (connection.kind === 'connected') {
      connection.client.retryNow();
    } else if (connection.kind !== 'refused') {
      this.#connections.delete(daemon);
      this.#quiet.forget(daemon);
      this.#changed();
      this.connection(daemon);
    }
  }

  /** Whether this machine answers right now: read, not away, its live feed up. */
  #answers(daemon: string): boolean {
    const connection = this.#connections.get(daemon);
    if (connection?.kind !== 'connected') return false;
    return connection.client.inventory?.kind === 'read' && !connection.client.away && this.online(daemon);
  }

  /** Tells the ledger what this machine does now, and arms the one timer that wakes the page when the grace runs out. */
  #noteQuiet(daemon: string): void {
    const connection = this.#connections.get(daemon);
    if (connection === undefined || connection.kind === 'refused') {
      this.#quiet.forget(daemon);
      return;
    }
    if (!this.#quiet.note(daemon, this.#answers(daemon))) return;
    this.#armQuiet(daemon);
  }

  /** The one timer that wakes the page when the grace of a silence runs out. */
  #armQuiet(daemon: string): void {
    const left = this.#quiet.graceLeft(daemon);
    if (left === undefined || left <= 0) return;
    clearTimeout(this.#quietTimers.get(daemon));
    const armedAt = this.#now();
    const timer = setTimeout(() => {
      this.#quietTimers.delete(daemon);
      // A timer that ran far later than it was set for means the page was asleep (a phone in a pocket): that time was not listening.
      if (this.#now() - armedAt > left + QUIET_SLEEP_SLACK_MS) {
        this.resumed();
        return;
      }
      this.#changed();
    }, left + 1);
    (timer as { unref?: () => void }).unref?.();
    this.#quietTimers.set(daemon, timer);
  }

  /**
   * The page is in sight again after being hidden, frozen or asleep: it has not been listening, so it assumes every computer answers and the
   * grace of each silence begins now (`quiet.ts`). Called when the tab shows again, when a frozen page is restored, and by the timer above.
   */
  resumed(): void {
    for (const daemon of this.#quiet.resume()) this.#armQuiet(daemon);
    this.#changed();
  }

  /** Listens for the page coming back into sight: `visibilitychange` to visible, `pageshow` and `resume` (a frozen page thawing). */
  #watchSight(): void {
    const page = globalThis.document;
    if (page === undefined) return;
    const back = (): void => {
      if (page.visibilityState === 'hidden') return;
      this.resumed();
    };
    page.addEventListener('visibilitychange', back);
    globalThis.addEventListener?.('pageshow', back);
    page.addEventListener('resume', back);
  }

  /** Whether this page was refused on this machine (`4403`): the frame says so and offers to pair again. */
  isRefused(daemon: string): boolean {
    return this.#connections.get(daemon)?.kind === 'refused';
  }

  /** Whether this page was refused because the daemon at this address is not the one paired (the walk proved it): pair again. */
  isReplaced(daemon: string): boolean {
    const held = this.#connections.get(daemon);
    return held?.kind === 'refused' && held.replaced === true;
  }

  #drop(daemon: string): void {
    const connection = this.#connections.get(daemon);
    if (connection?.kind === 'connected') {
      connection.client.stop();
      // The transport's own sessions end here too (R568): the client only stops what it holds, and a request lane
      // opened by this device would otherwise stay live after the unpair.
      connection.transport.close?.();
    }
    this.#connections.delete(daemon);
    this.#quiet.forget(daemon);
    clearTimeout(this.#quietTimers.get(daemon));
    this.#quietTimers.delete(daemon);
    void this.#syncs.get(daemon)?.forget();
    this.#syncs.delete(daemon);
    this.#shape?.clear(daemon);
    // Unpair, forget, remove, eviction by the machine limit, and a re-pair (before the new pairing is visible).
    this.#kept.get(daemon)?.forget();
    this.#kept.delete(daemon);
    void this.#held?.forget(daemon);
    void this.#drafts?.forget(daemon);
    this.#grants.drop(daemon);
    this.#places.delete(daemon);
    // The only place a daemon's clients go: a re-pair opens a new connection, so its clients are new objects.
    this.loading.detach(daemon);
    this.#halves.dropDaemon(daemon);
    this.#hooks.clearDaemon(daemon);
    this.layouts.stop(daemon);
  }

  #changed(): void {
    for (const daemon of this.#connections.keys()) this.#noteQuiet(daemon);
    this.#version += 1;
    for (const listener of this.#listeners) listener();
  }
}
