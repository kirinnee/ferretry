import { createServer } from 'node:net';
import { milliseconds } from '@ferretry/std';
import {
  type BrowserMode,
  type BrowserProxyStatus,
  DEFAULT_BROWSER_IDENTITY,
  isRemoteBrowserMachine,
  AUDIT,
  ProxyCredentialSentDetailSchema,
  REMOTE_BROWSER_LAUNCH_VERSION,
  type RemoteBrowserLaunch,
} from '../../contract/index.ts';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import type { RemoteOpen, RemoteOpenOptions } from '@ferretry/plugin-remotes/contract';
import { RemoteLaunches } from './remote-launches.ts';
import { remoteChild } from './remote.ts';
import type { ResolvedBrowserPorts } from '../proxy/wire/ports.ts';
import {
  type StealthLaunch,
  BrowserControlError,
  type BrowserProfilePort,
  RemoteLaunchFailed,
  browserEnvironment,
  type CdpEndpoint,
  type CdpTransport,
  defaultCdpTransport,
  honestChromeUserAgent,
  listenerHeldRefusal,
} from './control/index.ts';
import { type BrowserEngine, chromiumEngine } from './engine.ts';
import { browserProxyStatus, proxyEndpoint, type ResolvedBrowserProxy } from '../proxy/index.ts';
import type { BrowserSessionLauncher } from '../pages/service.ts';
import type { ChildHandle, Clock, FetchPort, SpawnPort } from '@ferretry/kernel/contract';
import type { BrowserAutomation } from '../pages/automation.ts';
import type { BrowserHost } from '../adapters/host.ts';
import type { ListenerProverPort } from './control/adapters/listener-prover.ts';
import type { BrowserDisplayPort } from './control/adapters/login-runtime.ts';
import { ProxySignInRelay } from '../proxy/adapters/sign-in-relay.ts';
import { BrowserWorkerClient, type StartWorker, type WorkerClientOptions } from './client.ts';
import type { IconMemory } from './icon-memory.ts';

/** Launches ONE identity's Chrome — in the machine's Browser mode (headless by default; a real
 * window when the owner asked for one), over that identity's own profile, shared by every session that uses the
 * identity — and the worker that drives it. Each identity has its own lease, DevTools port, display and proxy relay, so
 * identities launch and run in parallel and never share a process, a profile or a screen. The profile lease is held until both
 * Chrome and the worker are gone, so a login window can never open over a live automation browser —
 * and a lease kept because cleanup could not be confirmed closes the profile to EVERY later launch,
 * this same session's retry included; only confirmed cleanup or dead-owner recovery frees it.
 *
 * The worker is a PROCESS of its own (`kernel.spawn`, as today; lead decision, port-browsers r1), and Chrome is
 * spawned through `kernel.spawn` too. It reaches Chrome over the machine's DevTools transport (`CdpTransport`).
 * Today's PIPE (`CDP_PIPE_SWITCH`: Chrome's fds 3 and 4 handed to the worker as ITS fds 3 and 4, so nothing on this
 * host has an address to drive the owner's signed-in profile through) is REFUSED here, saying why: the kernel's spawn
 * gives a child no extra pipes and cannot hand one child's ends to another (GAP, kernel spawn). Over a PORT — the
 * default — Chrome listens on loopback and the worker connects to it once it answers — and only
 * once the kernel proves its ownership, or Chrome's own stderr names its unique browser WebSocket and
 * `/json/version` agrees. A known foreign listener always refuses. A free port is only a suggestion: two launches
 * may choose it, but only the Chrome that bound it can announce that endpoint on its own stderr. Either
 * way the daemon spawns Chrome itself, so it holds the real child: the pid on the lease, the exit it waits
 * on and the process it reaps are Chrome's own. A worker that dies is a browser restart: the daemon reaps Chrome
 * ITSELF (`LeasedBrowser`), never trusting the worker to have closed it, and starts a fresh pair on the next need. */
/** Who holds an identity's profile lease: that identity's browser, not any one session. */
const AGENT_BROWSER_HOLDER = 'agent-browser';

/**
 * How the launcher learns the machine's Browser mode, and where a Linux real window draws.
 *
 * The mode is READ AT EVERY LAUNCH, never cached: an owner who switches it gets it the next time the browser
 * starts, with no daemon restart. The display is the launcher's OWN private X server — never `$DISPLAY`,
 * which on a desktop host is the operator's real session — and the composition root closes it at shutdown.
 */
export interface SessionBrowserModeOptions {
  /** The machine this identity's profile lives on (`browsers.yaml` `machine`); absent or `local` means this one. */
  readonly machine?: (identity: string) => string | undefined;
  /** Whether a named worker is linked right now. Absent: no worker is known to this daemon yet, so every name is `unknown`. */
  readonly machineState?: (machine: string) => MachineState;
  /** Starts the remote browser program on a linked worker (`launch` is its one JSON text). Absent: no worker can be reached. */
  readonly remote?: (machine: string, launch: string, options?: RemoteOpenOptions) => Promise<RemoteOpen>;
  /** Writes an audit record. A proxy sign-in is sent to a worker only after the record of it is written. */
  readonly audit?: (draft: AuditDraft) => Promise<void>;
  /**
   * Why the worker cannot start on this host (no worker beside the daemon, no Node for a source checkout), checked
   * BEFORE the profile is leased like today's `worker.kind === 'missing'`; `undefined` when it can.
   */
  readonly workerRefusal?: () => string | undefined;
  /** This identity's memory of page icons (kept per identity, beside its profile): the same memory for every launch of it. Absent: no icon is remembered. */
  readonly icons?: (identity: string) => IconMemory;
  /** Scope-mode wrappers exec in place, preserving Chrome's PID, lease and DevTools fds 3/4. */
  readonly limits?: { browserCommand(command: readonly string[]): Promise<readonly string[]> };
  /** This machine's Browser mode right now. Absent means headless, which is what every daemon ran before. */
  readonly mode?: () => Promise<BrowserMode>;
  /** The private display a Linux `window` browser of the default identity draws into (the login window's own). */
  readonly display?: BrowserDisplayPort;
  /**
   * The display of any OTHER identity's window browser: its own X server, taken on first use and closed with its Chrome, so
   * two identities' windows, focus and live view never cross. Absent, such an identity shares `display`.
   */
  readonly identityDisplay?: (identity: string) => BrowserDisplayPort;
  /** The engine an identity runs (the machine's, or its own). Absent: Chromium, the only one. */
  readonly engine?: (identity: string) => BrowserEngine;
  /**
   * Whether this launch is a STEALTH identity's (the machine switch on and the identity not opted out), read at every
   * launch like the mode, and the hygiene it gets ({@link StealthLaunch}), given the proxy the launch resolved so its
   * exit can set the zone and language. `undefined` is every other launch, which is unchanged. An unreadable answer is
   * `undefined` too: hiding automation is never the fallback.
   */
  readonly stealth?: (proxy: ResolvedBrowserProxy | undefined, identity: string) => Promise<StealthLaunch | undefined>;
  /**
   * The proxy this identity's browser goes through (its own, else the machine's), read at every launch like the mode. Unlike the mode, a proxy
   * that cannot be resolved REFUSES the launch: starting without it would send traffic its owner asked to route
   * elsewhere straight out of this machine. `undefined` means no proxy.
   */
  readonly proxy?: (identity: string) => Promise<ResolvedBrowserProxy | undefined>;
  readonly remoteLaunches?: RemoteLaunches;
  readonly remoteInherits?: (identity: string) => boolean;
  readonly remoteProxy?: (
    identity: string,
    machine: string,
  ) => Promise<{
    readonly proxy?: ResolvedBrowserProxy;
    readonly inherited: boolean;
    readonly onDown?: 'stop' | 'direct';
    readonly valid: () => boolean;
  }>;
  /**
   * How the worker reaches Chrome's DevTools protocol, read at every launch like the mode. Absent, or
   * unreadable, means the default (`defaultCdpTransport`): the port. A pipe is refused ({@link PIPE_TRANSPORT_REFUSAL}).
   */
  readonly transport?: () => Promise<CdpTransport>;
  /** The DevTools port a PORT-transport Chrome is told to take. Defaults to a free one the kernel picks. */
  readonly cdpPort?: () => Promise<number>;
  /** Proves the listener on that port is the spawned Chrome's. Required. */
  readonly listenerProver: ListenerProverPort;
  /** Which loopback ports `browserPorts` asks for, read at every launch like the mode; absent means random. */
  readonly ports?: () => Promise<ResolvedBrowserPorts>;
  /**
   * Asked at each start that binds fixed ports: the sentence that declines it (the owner chose `refuse` and this
   * account's firewall check failed), or `undefined` to go ahead. An unreadable answer never blocks a start.
   */
  readonly checkFirewall?: () => Promise<string | undefined>;
  readonly platform?: NodeJS.Platform;
  /** The daemon-owned directory the worker stages downloads and PDFs in (the file tools read them from here). */
  readonly stageDirectory?: string;
  /** How long a signalled Chrome gets to exit before the next, harder step. Defaults to the shipped bound. */
  readonly shutdownTimeoutMs?: number;
}

/** What this daemon knows of a named machine: its worker's link is up, it was seen and is down, or it has never been seen. */
export type MachineState = 'online' | 'offline' | 'unknown';

/**
 * Why an identity cannot launch where its profile lives, or `undefined` when it is here. A profile lives on exactly one
 * machine and a launch never quietly falls back to this one: that would make a second copy of the profile. The sentence
 * always names the machine; an online one has no refusal: the launch goes to it (`launchRemote`).
 */
export function machineRefusal(identity: string, machine: string | undefined, state: MachineState): string | undefined {
  if (!isRemoteBrowserMachine(machine)) return undefined;
  const where = `The ${identity} browser identity lives on the machine "${machine}"`;
  if (state === 'unknown')
    return `${where}, which this daemon does not know. Link that worker, or set machine: local in browsers.yaml to use it here.`;
  if (state === 'offline')
    return `${where}, which is offline. Bring it back online, or set machine: local in browsers.yaml to use it here.`;
  return undefined;
}

/**
 * Why an identity's sign-in WINDOW cannot open here: the launch's own refusal, and for a worker that is online too, because that
 * window opens the profile on this machine and the profile is not here.
 */
export function signInRefusal(identity: string, machine: string | undefined, state: MachineState): string | undefined {
  if (!isRemoteBrowserMachine(machine)) return undefined;
  return (
    machineRefusal(identity, machine, state) ??
    `The ${identity} browser identity lives on the machine "${machine}", so its sign-in window cannot open here. Signing in on another machine is not built yet.`
  );
}

/** The sentence a pipe-transport launch is refused with, before anything is leased or spawned. */
export const PIPE_TRANSPORT_REFUSAL =
  "The browser's DevTools pipe is not available in this build: the browser worker is a process of its own, and " +
  "Ferretry cannot yet hand it Chrome's end of the pipe. Use the private loopback port, the default.";

/**
 * What the launcher reaches the world through: the kernel's ports, and the host facts no kernel port gives a half
 * yet (`./adapters/host.ts`, a declared GAP).
 */
export interface LauncherPorts {
  readonly clock: Clock;
  /** `kernel.spawn`: Chrome and its `--version`, under a name `permissions.spawn` declares. */
  readonly spawn: Pick<SpawnPort, 'start' | 'run'>;
  /** `kernel.fetch`: Chrome's `/json/version` on loopback (`permissions.network`). */
  readonly fetch: FetchPort;
  readonly host: Pick<BrowserHost, 'platform' | 'arch' | 'exists' | 'which'>;
}

/** The icon memory option for a worker of `identity`, when the daemon keeps one. */
const iconsOf = (modes: SessionBrowserModeOptions, identity: string): { readonly icons?: IconMemory } => {
  const icons = modes.icons?.(identity);
  return icons === undefined ? {} : { icons };
};

export class NodeSessionBrowserLauncher implements BrowserSessionLauncher {
  private readonly remoteLaunches: RemoteLaunches;
  constructor(
    private readonly profile: BrowserProfilePort,
    /** Starts the browser worker PROCESS (`kernel.spawn.start` of the worker program; `../index.ts`). */
    private readonly workers: StartWorker,
    private readonly ports: LauncherPorts,
    private readonly environment: Readonly<Record<string, string | undefined>>,
    private readonly connectWorker: (options: WorkerClientOptions) => Promise<BrowserWorkerClient> = options =>
      BrowserWorkerClient.connect(options),
    private readonly modes: SessionBrowserModeOptions,
  ) {
    this.remoteLaunches = new RemoteLaunches(ports.clock);
  }

  async launch(
    viewport: { readonly width: number; readonly height: number },
    identity: string = DEFAULT_BROWSER_IDENTITY,
  ): Promise<BrowserAutomation> {
    // Where the profile lives comes first: a remote identity needs nothing from this machine, and is never launched on it.
    const machine = this.modes.machine?.(identity);
    if (isRemoteBrowserMachine(machine))
      return await this.launchRemote(machine, identity, viewport).catch((error: unknown) => {
        throw error instanceof BrowserControlError && error.code !== 'launch_failed'
          ? error
          : new RemoteLaunchFailed(error);
      });
    // Both preconditions are checked BEFORE the profile is leased: a machine with no worker or no browser has
    // nothing to clean up, and the refusal is the one plain sentence that names the fix.
    const noWorker = this.modes.workerRefusal?.();
    if (noWorker !== undefined) throw new BrowserControlError('launch_failed', noWorker);
    const host = this.ports.host;
    const engine = this.modes.engine?.(identity) ?? chromiumEngine;
    const executable = engine.executable(host, this.environment);
    // The display is a precondition too: a Linux real window with no Xvfb refuses here, before any lease.
    const platform = this.modes.platform ?? host.platform;
    const configuredMode = await this.mode();
    const transport = (await this.modes.transport?.().catch(() => undefined)) ?? defaultCdpTransport();
    // Refused before anything is leased or spawned, and never quietly swapped for the port: GAP (kernel spawn).
    if (transport === 'pipe') throw new BrowserControlError('launch_failed', PIPE_TRANSPORT_REFUSAL);
    const ports = await this.modes.ports?.();
    if (ports?.kind === 'refused') throw new BrowserControlError('launch_failed', ports.reason);
    const fixed = ports?.kind === 'fixed' ? ports.ports : undefined;
    if (fixed !== undefined) {
      const refusal = await this.modes.checkFirewall?.().catch(() => undefined);
      if (refusal !== undefined) throw new BrowserControlError('launch_failed', refusal);
    }
    const proxy = await this.modes.proxy?.(identity);
    const stealth = await this.modes.stealth?.(proxy, identity).catch(() => undefined);
    // A stealth identity is always a real window, whatever Browser mode says: a headless Chrome is the first thing a bot check reads.
    const mode: BrowserMode = stealth === undefined ? configuredMode : 'window';
    const version = await engine.version(this.ports.spawn, executable);
    const displayPort = mode === 'window' && platform === 'linux' ? this.displayPort(identity) : undefined;
    const display = displayPort === undefined ? undefined : await displayPort.display();
    // Only a display this launch took for its own identity goes away with its Chrome; the default identity's is the login window's too.
    const ownDisplay = identity === DEFAULT_BROWSER_IDENTITY ? undefined : displayPort;
    let lease: Awaited<ReturnType<BrowserProfilePort['acquire']>>;
    try {
      lease = await this.profile.acquire(identity, { sessionId: AGENT_BROWSER_HOLDER });
    } catch (error) {
      await ownDisplay?.close().catch(() => undefined);
      throw error;
    }
    let chrome: ChromeChild | undefined;
    let relay: ProxySignInRelay | undefined;
    try {
      const cdp: Extract<CdpEndpoint, { readonly kind: 'port' }> = {
        kind: 'port',
        port: fixed?.cdp ?? (await (this.modes.cdpPort ?? freePort)()),
      };
      const prover = this.modes.listenerProver;
      if (proxy?.credentials !== undefined) {
        relay = await ProxySignInRelay.start(proxyEndpoint(proxy.setting.url), proxy.credentials, undefined, {
          ...(fixed === undefined ? {} : { port: fixed.relay }),
          holder: async taken => await prover.holder(taken),
        });
      }
      const userAgent = honestChromeUserAgent(version, platform, host.arch);
      const chromeCommand = [
        // HEADLESS unless the owner chose a real window. A real window keeps every page's window painting
        // while another has focus (`agentBrowserArguments`), because an agent may be driving — and a
        // person watching — any of them at once.
        ...engine.command(executable, lease.profile, cdp, viewport, platform, mode, {
          ...(userAgent === undefined ? {} : { userAgent }),
          ...(stealth === undefined ? {} : { stealth }),
          ...(proxy === undefined
            ? {}
            : {
                proxy: {
                  server: relay === undefined ? proxy.setting.url : `http://127.0.0.1:${relay.port}`,
                  bypass: proxy.setting.bypass,
                },
              }),
        }),
      ];
      const [program, ...args] = (await this.modes.limits?.browserCommand(chromeCommand)) ?? chromeCommand;
      if (program === undefined) throw new BrowserControlError('launch_failed', 'no Chrome command to run');
      chrome = chromeChild(
        this.ports.spawn.start(program, args, {
          // The window's cookie rides with its display: a Chrome without it is refused by the private X server.
          env: defined({
            ...browserEnvironment(
              display,
              this.environment,
              display === undefined ? undefined : displayPort?.authority(),
            ),
            // Chrome takes its zone from the process: the identity's own, where its proxy exit named one.
            ...(stealth?.timezone === undefined ? {} : { TZ: stealth.timezone }),
            ...(stealth?.locale === undefined ? {} : { LANGUAGE: stealth.locale.replace('-', '_') }),
          }),
        }),
      );
      // Stderr is kept for the launch diagnostic; stdout (ignored today) is drained so it can never fill.
      void drain(chrome.stdout);
      const diagnostics = collectTail(chrome.stderr);
      // Recorded BEFORE anything else can fail: from here on, the Chrome holding the profile is this pid.
      await lease.updateChromePid(chrome.pid, version);
      const endpoint = await waitForCdp(
        this.ports,
        `http://127.0.0.1:${cdp.port}`,
        cdp.port,
        chrome,
        diagnostics,
        prover,
      );
      let worker: BrowserWorkerClient;
      try {
        worker = await this.connectWorker({
          start: this.workers,
          clock: this.ports.clock,
          endpoint,
          environment: this.environment,
          ...(stealth === undefined ? {} : { stealth: true }),
          // Two Chromes number their pages alike: another identity's ids carry its name, so they never meet.
          ...(identity === DEFAULT_BROWSER_IDENTITY ? {} : { pagePrefix: `${identity}-` }),
          profile: lease.profile,
          readyTimeoutMs: WORKER_ATTACH_TIMEOUT_MS,
          ...iconsOf(this.modes, identity),
          ...(this.modes.stageDirectory === undefined ? {} : { stageDirectory: this.modes.stageDirectory }),
        });
      } catch (error) {
        throw await attachFailure(this.ports.clock, error, chrome, diagnostics);
      }
      return new LeasedBrowser(
        worker,
        chrome,
        lease,
        this.ports.clock,
        this.modes.shutdownTimeoutMs,
        relay,
        proxy === undefined ? undefined : browserProxyStatus(proxy.setting),
        // A window on a desktop other than Linux's private display draws on this computer's own clipboard.
        mode === 'window' && platform !== 'linux',
        ownDisplay,
      );
    } catch (error) {
      // A failed launch owns the same ordering obligation as a close: the browser it started is still
      // holding this profile, so the lease is released only once that Chrome is CONFIRMED gone — and
      // never on the strength of a signal alone. SIGKILL first because a Chrome its worker never attached
      // to — or that never reached its debugging endpoint — has no clean shutdown left to perform. Retaining the lease is the safe
      // outcome and never the reported one: the caller still gets the error that failed the launch —
      // and the obvious retry of that same session is refused by the store like anyone else, because
      // the Chrome this record still names may be the one that would not die.
      if (
        chrome === undefined ||
        (await reapChrome(this.ports.clock, chrome, 'SIGKILL', this.modes.shutdownTimeoutMs))
      ) {
        await lease.release().catch(() => undefined);
      }
      await relay?.close().catch(() => undefined);
      await ownDisplay?.close().catch(() => undefined);
      throw error;
    }
  }

  /**
   * The identity's browser on the worker machine that holds its profile. The daemon decides everything it decides for a local
   * launch (mode, proxy and its sign-in, stealth) and the worker's own program carries it out: Chrome, its DevTools port and the
   * proxy sign-in relay all stay on that machine. A machine that is not linked refuses with a sentence; nothing falls back to
   * this one, because that would make a second copy of the profile.
   */
  private async launchRemote(
    machine: string,
    identity: string,
    viewport: { readonly width: number; readonly height: number },
  ): Promise<BrowserAutomation> {
    const state = this.modes.machineState?.(machine) ?? 'unknown';
    const refusal = machineRefusal(identity, machine, state);
    if (refusal !== undefined) throw new BrowserControlError('launch_failed', refusal);
    const remote = this.modes.remote;
    if (remote === undefined)
      throw new BrowserControlError('launch_failed', machineRefusal(identity, machine, 'unknown') ?? '');
    return await (this.modes.remoteLaunches ?? this.remoteLaunches).run(identity, async ticket => {
      // The worker was named before this launch waited for the previous browser to retire. The identity may have moved since: the
      // recipient is the identity's CURRENT placement, read after the wait, and every later permit re-reads it, so a worker the
      // identity has left receives no launch and no credential.
      const placed = (): boolean => this.modes.machine?.(identity) === machine;
      if (!placed())
        throw new BrowserControlError(
          'launch_failed',
          `The browser for "${identity}" moved to another machine while its previous browser was stopping; start it again.`,
        );
      // Mark inheritance before the first asynchronous read: a change during resolution invalidates this launch too.
      if (this.modes.remoteInherits?.(identity) !== false) ticket.inherit();
      const choice = await this.modes.remoteProxy?.(identity, machine);
      const proxy = choice === undefined ? await this.modes.proxy?.(identity) : choice.proxy;
      const valid = (): boolean => placed() && ticket.valid() && (choice?.valid() ?? true);
      const stealth = await this.modes.stealth?.(proxy, identity).catch(() => undefined);
      const launch: RemoteBrowserLaunch = {
        v: REMOTE_BROWSER_LAUNCH_VERSION,
        identity,
        viewport: { width: viewport.width, height: viewport.height },
        // A stealth identity is always a real window, as it is here.
        mode: stealth === undefined ? await this.mode() : 'window',
        engine: (this.modes.engine?.(identity) ?? chromiumEngine).id,
        ...(stealth === undefined ? {} : { stealth }),
        ...(identity === DEFAULT_BROWSER_IDENTITY ? {} : { pagePrefix: `${identity}-` }),
        proxy:
          proxy === undefined
            ? null
            : {
                url: proxy.setting.url,
                bypass: [...proxy.setting.bypass],
                ...(proxy.credentials === undefined ? {} : { credentials: proxy.credentials }),
                ...(choice?.onDown === undefined ? {} : { onDown: choice.onDown }),
              },
      };
      // A proxy's sign-in is a COPY of a secret to another machine: only to the worker named by its device id, and only after the
      // record of it (identity and worker id, never a value) is written. Without a way to record it, nothing is sent.
      const audit = this.modes.audit;
      if (proxy?.credentials !== undefined && audit === undefined)
        throw new BrowserControlError(
          'launch_failed',
          'The proxy sign-in cannot be recorded here, so it is not sent to another machine.',
        );
      const opened = await remote(machine, JSON.stringify(launch), {
        valid,
        started: process => ticket.track(process),
        ...(proxy?.credentials === undefined || audit === undefined
          ? {}
          : {
              byId: true as const,
              before: async (worker: string) => {
                if (!valid()) throw new Error('proxy changed');
                await audit({
                  event: AUDIT.proxyCredentialSent,
                  actor: { kind: 'host' },
                  outcome: 'succeeded',
                  detail: ProxyCredentialSentDetailSchema.parse({ identity, worker }),
                });
              },
            }),
      });
      if (!opened.ok) throw new BrowserControlError('launch_failed', opened.sentence);
      await ticket.record(opened.process);
      let worker: BrowserWorkerClient;
      try {
        worker = await this.connectWorker({
          start: () => remoteChild(opened.process),
          clock: this.ports.clock,
          endpoint: 'remote',
          readyTimeoutMs: WORKER_ATTACH_TIMEOUT_MS,
          ...iconsOf(this.modes, identity),
          lostSentence: `The machine "${machine}" went offline, so its browser ended.`,
        });
      } catch (error) {
        opened.process.close();
        throw error;
      }
      return new RemoteBrowser(
        machine,
        worker,
        this.ports.clock,
        this.modes.shutdownTimeoutMs,
        proxy === undefined ? undefined : browserProxyStatus(proxy.setting),
      );
    });
  }

  /** The Browser mode to launch in. A setting that cannot be read is the default, never a refusal: the
   *  agent browser must still start on a machine whose configuration is momentarily unreadable. */
  private async mode(): Promise<BrowserMode> {
    return (await this.modes.mode?.().catch(() => undefined)) ?? 'headless';
  }

  /** The display this identity's window draws into; absent when the daemon has none (the refusal is made when it is asked). */
  private displayPort(identity: string): BrowserDisplayPort {
    const port =
      identity === DEFAULT_BROWSER_IDENTITY
        ? this.modes.display
        : (this.modes.identityDisplay?.(identity) ?? this.modes.display);
    if (port === undefined) {
      throw new BrowserControlError('launch_failed', 'this daemon has no private display for a real browser window');
    }
    return port;
  }
}

class LeasedBrowser implements BrowserAutomation {
  /**
   * Resolves only once teardown has finished, never before it. The delay is the contract: an owner
   * that learns the browser died reacts by starting another one or opening a login window, and either
   * would race this teardown for the profile if the news arrived first.
   *
   * What teardown finished HAVING DONE is the honest part. On the verified path both children are
   * reaped and the lease is released. When a child could not be confirmed dead the lease is
   * deliberately kept, and this still resolves — the promise reports that cleanup has run its course,
   * not that the profile is free.
   */
  readonly unexpectedExit: Promise<number>;
  private teardown?: Promise<void>;
  constructor(
    private readonly worker: BrowserWorkerClient,
    /** Absent for a remote browser: Chrome and the profile lease are the worker machine's. */
    private readonly chrome: ChromeChild | undefined,
    private readonly lease: Awaited<ReturnType<BrowserProfilePort['acquire']>> | undefined,
    private readonly clock: Clock,
    private readonly shutdownTimeoutMs: number = CHROME_SHUTDOWN_TIMEOUT_MS,
    private readonly relay?: ProxySignInRelay,
    readonly proxy?: BrowserProxyStatus,
    private readonly clipboardShared = false,
    /** The identity's own X server, closed with its Chrome. */
    private readonly display?: BrowserDisplayPort,
  ) {
    // Either child settling means the SESSION is over: the worker without Chrome drives nothing, and
    // Chrome without its worker is a window still holding the profile that nothing drives — and is never
    // reattached to. So both mean the same teardown, and the one that
    // survived is what teardown exists to kill. The browser service then launches a fresh pair on the
    // next need: a worker crash is a browser restart, never a reattach.
    this.unexpectedExit = Promise.race([
      worker.unexpectedExit,
      ...(chrome === undefined ? [] : [chrome.exited.then(code => code ?? -1)]),
    ]).then(async code => {
      await this.stop();
      return code;
    });
  }
  navigate: BrowserAutomation['navigate'] = (pageId, url) => this.worker.navigate(pageId, url);
  onPageClosed = (listener: (pageId: string) => void): void => this.worker.onPageClosed(listener);
  onPageChanged = (listener: (pageId: string) => void): void => this.worker.onPageChanged(listener);
  click: BrowserAutomation['click'] = (pageId, target, options) => this.worker.click(pageId, target, options);
  type: BrowserAutomation['type'] = (pageId, target, text, options) => this.worker.type(pageId, target, text, options);
  pointer: BrowserAutomation['pointer'] = (pageId, act) => this.worker.pointer(pageId, act);
  read: BrowserAutomation['read'] = (pageId, options) => this.worker.read(pageId, options);
  screenshot: BrowserAutomation['screenshot'] = (pageId, options) => this.worker.screenshot(pageId, options);
  upload: BrowserAutomation['upload'] = (pageId, target, paths, mode) =>
    this.worker.upload(pageId, target, paths, mode);
  download: BrowserAutomation['download'] = (pageId, downloadId) => this.worker.download(pageId, downloadId);
  pdf: BrowserAutomation['pdf'] = pageId => this.worker.pdf(pageId);
  evaluate: BrowserAutomation['evaluate'] = (pageId, script) => this.worker.evaluate(pageId, script);
  back: BrowserAutomation['back'] = pageId => this.worker.back(pageId);
  forward: BrowserAutomation['forward'] = pageId => this.worker.forward(pageId);
  reload: BrowserAutomation['reload'] = pageId => this.worker.reload(pageId);
  copyRead: BrowserAutomation['copyRead'] = (pageId, target, part, attribute) =>
    this.worker.copyRead(pageId, target, part, attribute);
  /** A real window on a desktop shares this computer's own clipboard: nothing is read from it. */
  copyClipboard: BrowserAutomation['copyClipboard'] = async pageId =>
    this.clipboardShared ? { ok: false, reason: 'shared' } : await this.worker.copyClipboard(pageId);
  clearClipboard: BrowserAutomation['clearClipboard'] = async () =>
    this.clipboardShared ? true : await this.worker.clearClipboard();
  inputDocument: BrowserAutomation['inputDocument'] = pageId => this.worker.inputDocument(pageId);
  pushNumberRead: NonNullable<BrowserAutomation['pushNumberRead']> = pageId => this.worker.pushNumberRead(pageId);
  captchaProbe: NonNullable<BrowserAutomation['captchaProbe']> = pageId => this.worker.captchaProbe(pageId);
  captchaInject: NonNullable<BrowserAutomation['captchaInject']> = (pageId, answer) =>
    this.worker.captchaInject(pageId, answer);
  inputText = (pageId: string): Promise<string> => this.worker.inputText(pageId);
  inputProbe: NonNullable<BrowserAutomation['inputProbe']> = (pageId, expected, fieldIds, dummy) =>
    this.worker.inputProbe(pageId, expected, fieldIds, dummy);
  inputObserve: BrowserAutomation['inputObserve'] = (pageId, fields) => this.worker.inputObserve(pageId, fields);
  inputRefind: BrowserAutomation['inputRefind'] = (pageId, expected, fields) =>
    this.worker.inputRefind(pageId, expected, fields);
  inputShot: BrowserAutomation['inputShot'] = (pageId, facts) => this.worker.inputShot(pageId, facts);
  inputType: BrowserAutomation['inputType'] = (pageId, expected, values, submit) =>
    this.worker.inputType(pageId, expected, values, submit);
  inputArm: NonNullable<BrowserAutomation['inputArm']> = (pageId, expected, fieldIds) =>
    this.worker.inputArm(pageId, expected, fieldIds);
  inputClear: NonNullable<BrowserAutomation['inputClear']> = (pageId, job) => this.worker.inputClear(pageId, job);
  location: BrowserAutomation['location'] = pageId => this.worker.location(pageId);
  newPage: BrowserAutomation['newPage'] = options => this.worker.newPage(options);
  closePage: BrowserAutomation['closePage'] = pageId => this.worker.closePage(pageId);
  resize: BrowserAutomation['resize'] = (pageId, viewport) => this.worker.resize(pageId, viewport);
  lifecycle: BrowserAutomation['lifecycle'] = (pageId, request) => this.worker.lifecycle(pageId, request);
  startScreencast: BrowserAutomation['startScreencast'] = (pageId, viewport, listener, stopped) =>
    this.worker.startScreencast(pageId, viewport, listener, stopped);
  stopScreencast: BrowserAutomation['stopScreencast'] = (pageId, listener) =>
    this.worker.stopScreencast(pageId, listener);
  setScreencastPace: NonNullable<BrowserAutomation['setScreencastPace']> = (pageId, listener, castMs, crisp) =>
    this.worker.setScreencastPace(pageId, listener, castMs, crisp);
  dispatchInput: BrowserAutomation['dispatchInput'] = (pageId, input, document) =>
    this.worker.dispatchInput(pageId, input, document);
  async close(): Promise<void> {
    await this.stop();
  }
  /**
   * Single-flight: a normal close and either child's unexpected exit converge on ONE teardown. A
   * second attempt joins the first rather than repeating it, so no signal is ever aimed at a pid the
   * kernel has already recycled and no lease a later session now holds is released out from under it.
   */
  private stop(): Promise<void> {
    this.teardown ??= this.teardownOnce();
    return this.teardown;
  }
  private async teardownOnce(): Promise<void> {
    // The worker first: it holds the CDP connection and closes Chrome cleanly when it still can. Its
    // own close already escalates until the worker process is really gone and FAILS ONLY when it could
    // not confirm that, so the answer is kept rather than swallowed: a worker still standing is a
    // browser still reachable, whatever happened to Chrome.
    const workerGone = await this.worker.close().then(succeeded, failed);
    // Chrome is reaped HERE, by the daemon that spawned it, either way — a worker that would not die, or one that
    // died first, is no reason to leave a browser up (and the worker's process group is not signalled: GAP).
    const chromeGone =
      this.chrome === undefined || (await reapChrome(this.clock, this.chrome, 'SIGINT', this.shutdownTimeoutMs));
    await this.relay?.close().catch(() => undefined);
    // An X server of its own lives exactly as long as its Chrome: nothing is drawing on it once Chrome is confirmed gone.
    if (chromeGone) await this.display?.close().catch(() => undefined);
    // Released LAST and only on BOTH confirmations: a lease that outlives either child by even a
    // moment lets a login window or the next session open a second Chrome over a profile the first one
    // is still writing to. A survivor therefore KEEPS the lease — an unreleased lease costs this
    // daemon its one shared profile, while a released one costs a live browser's profile its
    // integrity. Kept means kept against EVERYONE: the store refuses every later acquirer,
    // including this same session restarting, and no retry ever clears it. A later daemon re-derives
    // the verdict from the pids the record names and reclaims only once they are confirmed gone — a
    // Chrome that survived is refused across a restart too, which is the point rather than a defect.
    if (workerGone && chromeGone) await this.lease?.release().catch(() => undefined);
  }
}

/**
 * A browser on a worker machine. The driving is the same; what a person's machine cannot do for it is refused in a sentence.
 * Files a page downloads, PDFs it prints and files it is handed live on the worker's disk, not here, and carrying them over the
 * link is not built, so these three say so rather than reach for a path that is not on this machine.
 */
export class RemoteBrowser extends LeasedBrowser {
  constructor(
    private readonly machine: string,
    worker: BrowserWorkerClient,
    clock: Clock,
    shutdownTimeoutMs: number | undefined,
    proxy: BrowserProxyStatus | undefined,
  ) {
    super(worker, undefined, undefined, clock, shutdownTimeoutMs, undefined, proxy);
  }
  private files(): never {
    throw new BrowserControlError(
      'bad_request',
      `This browser runs on the machine "${this.machine}". Downloads, PDFs and uploads are not carried over the link yet.`,
    );
  }
  override upload: BrowserAutomation['upload'] = async () => this.files();
  override download: BrowserAutomation['download'] = async () => this.files();
  override pdf: BrowserAutomation['pdf'] = async () => this.files();
}

/**
 * Bounded shutdown budget for the private Chrome — the same one the worker transport gives its own
 * child. Long enough for a browser to flush a profile it was told to close, short enough that one
 * wedged process cannot hold a session's teardown, or daemon shutdown, open indefinitely.
 */
const CHROME_SHUTDOWN_TIMEOUT_MS = 2_000;

/**
 * Escalates until Chrome is gone and reports WHETHER IT ACTUALLY WENT. The first signal is SIGINT, never SIGTERM: SIGTERM ends Chrome
 * without writing what is younger than its last write (a sign-in cookie of a day among it), SIGINT is its orderly shutdown. A signal is a request, not an
 * outcome: a browser routinely traps SIGTERM so it can close its profile cleanly, so releasing a
 * profile lease on the strength of having sent one is how a second Chrome opens over a live one.
 *
 * Bounded, so this can never become a shutdown hang — but a bound that expires is a failure to reap,
 * not a licence to proceed, which is why the answer is returned rather than swallowed. Nothing else
 * can stand in for it: Chrome's own SingletonLock would warn the next acquirer, but a browser killed
 * before it finished starting has not written one yet.
 */
async function reapChrome(
  clock: Clock,
  chrome: ChromeChild,
  first: 'SIGINT' | 'SIGKILL',
  timeoutMs: number = CHROME_SHUTDOWN_TIMEOUT_MS,
): Promise<boolean> {
  signalChrome(chrome, first);
  if (await exitedWithin(clock, chrome, timeoutMs)) return true;
  signalChrome(chrome, 'SIGKILL');
  return await exitedWithin(clock, chrome, timeoutMs);
}

/** Named so a shutdown reads as the two-outcome question it is, rather than as a swallowed rejection. */
const succeeded = (): boolean => true;
const failed = (): boolean => false;

function signalChrome(chrome: ChromeChild, signal: 'SIGINT' | 'SIGKILL'): void {
  try {
    chrome.kill(signal);
  } catch {
    // Already exited between the last wait and this signal, which is the outcome we wanted.
  }
}

/** A wait that is always cleared, so a reaped child leaves no timer holding the runtime alive. */
async function exitedWithin(clock: Clock, chrome: ChromeChild, timeoutMs: number): Promise<boolean> {
  let cancel: (() => void) | undefined;
  try {
    return await Promise.race([
      chrome.exited.then(() => true),
      new Promise<boolean>(resolve => {
        cancel = clock.after(milliseconds(timeoutMs), () => resolve(false));
      }),
    ]);
  } finally {
    cancel?.();
  }
}

/** Chrome as the daemon holds it: the kernel's child, and the code it exited with once it has. */
interface ChromeChild {
  readonly pid: number;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<number | null>;
  /** `undefined` while it runs; `null` when a signal ended it. */
  exitCode(): number | null | undefined;
  kill(signal: 'SIGINT' | 'SIGKILL'): void;
}

function chromeChild(child: ChildHandle): ChromeChild {
  let code: number | null | undefined;
  const exited = child.exited.then(
    value => {
      code = value;
      return value;
    },
    () => {
      code = null;
      return null;
    },
  );
  return {
    pid: child.pid,
    stdout: child.stdout,
    stderr: child.stderr,
    exited,
    exitCode: () => code,
    kill: signal => child.kill(signal),
  };
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<void> {
  try {
    for await (const _chunk of stream) {
      // discarded
    }
  } catch {
    // The pipe closing with the child is the normal end of this drain.
  }
}

function defined(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) if (value !== undefined) result[key] = value;
  return result;
}
async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('Chrome port unavailable'))));
    });
  });
}
/**
 * Waits for Chrome's debugging endpoint — asking it for `/json/version` only once the kernel shows the listener
 * on its port is this Chrome's own socket, so nothing is ever sent to a program that took the port first. A
 * listener that is not Chrome's refuses at once. Even without kernel evidence (macOS), only the browser WebSocket
 * announced on this child's stderr is accepted, and the worker pins that URL rather than resolving the port again.
 */
// read-scoped: none — it waits for Chrome's DevTools port and shows no page text
async function waitForCdp(
  ports: Pick<LauncherPorts, 'clock' | 'fetch'>,
  endpoint: string,
  port: number,
  chrome: ChromeChild,
  diagnostics: () => string,
  prover: ListenerProverPort,
): Promise<string> {
  const deadline = ports.clock.nowMs() + 20_000;
  let exited = false;
  while (ports.clock.nowMs() < deadline) {
    const proof = await prover.prove(port, chrome.pid);
    if (proof.kind === 'foreign') throw new BrowserControlError('launch_failed', listenerHeldRefusal(port, proof.uid));
    if (
      proof.kind === 'proven' &&
      (await ports.fetch
        .request(`${endpoint}/json/version`)
        .then(response => response.ok)
        .catch(() => false))
    )
      return endpoint;
    const own = /DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/[A-Za-z0-9-]+)/u.exec(
      diagnostics(),
    );
    if (proof.kind !== 'absent' && own?.[1] !== undefined && Number(own[2]) === port) {
      const version = await ports.fetch
        .request(`${endpoint}/json/version`)
        .then(async response =>
          response.ok ? ((await response.json()) as { webSocketDebuggerUrl?: unknown }) : undefined,
        )
        .catch(() => undefined);
      if (version?.webSocketDebuggerUrl === own[1]) return own[1];
    }
    exited = await exitedWithin(ports.clock, chrome, 100);
    if (exited) break;
  }
  const why = exited
    ? `Chrome exited with code ${chrome.exitCode() ?? 'unknown'}`
    : 'Chrome was still running after 20s';
  const said = diagnostics();
  throw new BrowserControlError(
    'launch_failed',
    `Chrome did not expose its private debugging endpoint (${why})${said === '' ? '' : `: ${said}`}`,
  );
}

/** How long a freshly spawned Chrome and its worker get to finish the DevTools handshake (today's budget). */
const WORKER_ATTACH_TIMEOUT_MS = 25_000;

/** How long a Chrome whose worker could not attach gets to show that it is the one that died. */
const CHROME_EXIT_GRACE_MS = 250;

/**
 * Why a worker could not attach, told as Chrome's failure when Chrome is what died: a Chrome that exits closes
 * its end of the pipe, the worker's handshake fails on it, and "the worker failed" alone would hide the
 * browser's own words about why it would not start.
 */
async function attachFailure(
  clock: Clock,
  error: unknown,
  chrome: ChromeChild,
  diagnostics: () => string,
): Promise<unknown> {
  if (!(await exitedWithin(clock, chrome, CHROME_EXIT_GRACE_MS))) return error;
  const said = diagnostics();
  return new BrowserControlError(
    'launch_failed',
    `Chrome exited with code ${chrome.exitCode() ?? 'unknown'} before its worker could attach${said === '' ? '' : `: ${said}`}`,
  );
}

const CHROME_STDERR_TAIL_BYTES = 2_048;

/** Drains Chrome's stderr for the browser's whole life (an undrained pipe would eventually block it) and
 *  keeps only the last bytes, so a launch failure can say WHY Chrome did not start. */
function collectTail(stream: ReadableStream<Uint8Array>): () => string {
  let tail = '';
  let listening: string | undefined;
  void (async () => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of stream) {
        tail = (tail + decoder.decode(chunk, { stream: true })).slice(-CHROME_STDERR_TAIL_BYTES);
        listening ??= /DevTools listening on ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[A-Za-z0-9-]+[\r\n]/u
          .exec(tail)?.[0]
          .trim();
      }
    } catch {
      // The pipe closing with the child is the normal end of this drain.
    }
  })();
  return () => `${listening ?? ''} ${tail}`.trim().replace(/\s+/g, ' ');
}
