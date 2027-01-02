import { RemoteLaunches } from './worker/remote-launches.ts';
import { PICTURE_WISH_KNOWN_FRAME } from '../contract/wire/picture-wish.ts';
import { chromeIsHere } from './worker/engine.ts';
import { ChromeQuestion } from './chrome-question/service.ts';
import type { ConfigFileDef, FerretId } from '@ferretry/kernel/contract';
import { err, milliseconds } from '@ferretry/std';
import { type DaemonContext, type DaemonHalf, implementDaemon, perNeeder } from '@ferretry/kernel/manifest';
import {
  type BrowserIdentityGuide,
  type BrowserProxySetting,
  type BrowsersApi,
  type BrowsersConfig,
  type BrowserStreamHello,
  CAPTCHA_SECRET_NAME,
  DEFAULT_MAX_RUNNING_IDENTITIES,
  PageChanged,
  PROXY_SECRET_NAMES,
  stealthOn,
  SurfaceNameSchema,
} from '../contract/index.ts';
import type { RemoteOpenOptions } from '@ferretry/plugin-remotes/contract';
import manifest from '../manifest.ts';
import { withAddressRuleKernel, withAddressRuleTools } from './address-rule.ts';
import { pageMask } from './masked-text.ts';
import { protectionWindows } from './protection/windows.ts';
import { type BrowserPageQuota, type BrowserSessionLauncher, BrowserSessionService } from './pages/service.ts';
import { IdentityBrowsers } from './pages/identities.ts';
import { type BrowserStreamOpener, type FerretBrowserGuard, pageRoutes, streamSocket } from './pages/routes.ts';
import { BrowsersReferenceMenu } from './pages/reference-menu.ts';
import { PoolRouting } from './proxy/pool.ts';
import {
  BrowserProxyTester,
  kernelProxyReader,
  proxyEndpoint,
  readProxySecrets,
  resolveBrowserProxy,
} from './proxy/index.ts';
import { TunnelProxyProbe } from './proxy/adapters/probe.ts';
import { proxyRoutes } from './proxy/routes.ts';
import { identityRoutes } from './pages/identity-routes.ts';
import { KernelFrameClock } from './stream/frame-clock.ts';
import { allOf, scopeDelivery, sealedDelivery } from './stream/delivery.ts';
import { heldViewerHost } from './stream/held-host.ts';
import { ViewerScope } from './stream/viewer-scope.ts';
import { BrowserViewerStream } from './stream/viewer-stream.ts';
import { pageTarget, TypedIdentities } from './target/index.ts';
import { HostTrail } from './target/sign-in/host-trail.ts';
import { VaultPageApprovals } from './target/tools/phone-approvals.ts';
import { nodeStagedFiles } from './tools/adapters/staged-files.ts';
import { forgetsClosedPages, SurfaceControl } from './tools/control.ts';
import { rootFiles } from './tools/files.ts';
import { controlRoutes, refusing, toolHandlers } from './tools/index.ts';
import { pageToolHost } from './tools/page-host.ts';
import { agentControlPolicy } from './tools/agent-control.ts';
import { LoginRecovery } from './tools/recovery.ts';
import { RecoveryPage } from './tools/recovery-page.ts';
import { changePageOf } from './tools/change-page.ts';
import { machineChange, type MachineChangePorts, machineVerify } from './tools/machine-change.ts';
import { MACHINE_WINDOW, type MachineWindowPorts, machineSignIn } from './tools/machine-window.ts';
import { SignInDoors, TabActs } from './tools/sign-in-doors.ts';
import { machineActOf, withCountedActs } from './tools/counted-act.ts';
import { signInReader } from './tools/sign-in-reader.ts';
import { settledWhen } from './tools/settle.ts';
import { BrowserTools } from './tools/service.ts';
import { SealedPages } from './sealed/page-guards.ts';
import { SealedGate } from './sealed/gate.ts';
import { secureCopyReach } from './sealed/reach.ts';
import type { RecordedSurfaceEvent } from './tools/types.ts';
import { processHost } from './adapters/host.ts';
import { CapSolver, CaptchaSolving, captchaProxyOf, SpendLedger } from './challenges/solver.ts';
import { auditStealthSwitch } from './stealth-audit.ts';
import { closeLeavingRemotes } from './remote-placement.ts';
import { browserLaunchPart } from './launch-parts.ts';
import { KernelDetachedLauncher } from './open-url/launcher.ts';
import { systemOpenRoutes } from './open-url/routes.ts';
import { type DetachedLauncherPort, OpenUrlService } from './open-url/service.ts';
import { closeLeftoverBrowsers, spawnTerminate } from './leftovers.ts';
import { BrowserLoginWindowService } from './worker/control/adapters/login-window.ts';
import { ProcListenerProver } from './worker/control/adapters/listener-prover.ts';
import { NodeBrowserLoginRuntime, XvfbDisplay } from './worker/control/adapters/login-runtime.ts';
import { loopbackFirewallDoctor } from './proxy/firewall/doctor.ts';
import { BrowserProfileStore } from './worker/control/adapters/profile-store.ts';
import { IconMemory, admittedBy } from './worker/icon-memory.ts';
import { stealthLaunchFor } from './worker/control/policy.ts';
import type { StartWorker } from './worker/client.ts';
import { NodeSessionBrowserLauncher, signInRefusal, type MachineState } from './worker/launcher.ts';
import { NOT_THERE } from './pages/places.ts';
import { PlaceLauncher } from './worker/place-launcher.ts';
import { engineFor } from './worker/engine.ts';
import { workerCommand } from './worker/program.ts';
import { tiedSpawn } from './worker/tied-command.ts';
import { EndedBrowsers } from './pages/ended.ts';

/** Whether `browsers.yaml` holds this identity among its OWN entries: a name every object inherits (`constructor`, `toString`) is none. */
function isConfiguredIdentity(config: BrowsersConfig | undefined, identity: string): boolean {
  return config?.identities !== undefined && Object.hasOwn(config.identities, identity);
}

/** An identity's browser nobody watches or drives stops after this long, so a forgotten one does not hold its profile. */
const BROWSER_IDLE_TIMEOUT_MS = 15 * 60_000;

/** How often, and for how long at most (the profile lock's hold limit), an owner's sign-in card is checked for settling. */
const INPUT_SETTLE_POLL_MS = 2_000;
const INPUT_SETTLE_CAP_MS = 10 * 60_000;

/** `surface.*` event types mapped onto the published `PageChanged` change (a wake-up; the port is the truth). */
const PAGE_CHANGES: Readonly<
  Record<string, 'opened' | 'taken-over' | 'handed-back' | 'handed-over' | 'asked' | 'driving'>
> = {
  'surface.opened': 'opened',
  'surface.takeover': 'taken-over',
  'surface.handback': 'handed-back',
  'surface.handed': 'handed-over',
  'surface.asked': 'asked',
  'surface.driving': 'driving',
};

/**
 * Browsers' daemon half (§2.3; today's `bin/modules/browser.ts` and its `fyd.ts` wiring): one Chrome PER IDENTITY (the
 * built-in `agent` and each key of `identities:`) and the worker PROCESS that drives each (`kernel.spawn`, as today), the pages each ferret holds, the viewer stream,
 * the human sign-in window, the proxy test and state, surface control, and the browser tools. Every page act goes
 * through `kernel.act` with its `Op`; page text, addresses and titles are read under `kernel.redaction` (S16).
 */
export default implementDaemon(manifest, { build: ctx => buildBrowsers(ctx) });

/** What a test may stand in for when it builds the half (`../tests/unit/daemon.test.ts`); the daemon passes nothing. */
export interface BrowsersSeams {
  /** Starts the agent browser; by default Chrome and the worker process, both through `kernel.spawn`. */
  readonly launcher?: BrowserSessionLauncher;
  /** Who each page signs in; by default a fresh ledger on the kernel clock. */
  readonly identities?: TypedIdentities;
  /** Hands one address to the operating system's opener; by default `open`, `xdg-open` or `rundll32` through `kernel.spawn`. */
  readonly opener?: DetachedLauncherPort;
}

/** The daemon half, composed once: every piece below is built here and nowhere else. */
export function buildBrowsers(
  ctx: DaemonContext<typeof manifest>,
  seams: BrowsersSeams = {},
): DaemonHalf<typeof manifest> {
  // ONE address rule at the kernel seam (./address-rule.ts): every piece below reads and writes under this kernel, so
  // no address, title, snapshot, error message, log line or event it returns can carry a pairing-shaped fragment.
  // A delegating view, not a copy: every other port stays the kernel's own, read live.
  // What was done to each tab, and the ONE gate that counts every write that passes the act runner (tools/counted-act.ts).
  const tabActs = new TabActs();
  const kernel = withCountedActs(withAddressRuleKernel(ctx.kernel), tabActs);
  const vault = ctx.needs.vault;
  const host = processHost();
  const config = (): BrowsersConfig | undefined =>
    kernel.config.file(manifest.data.config[0] as ConfigFileDef<BrowsersConfig>);
  const which = (name: string) => () => host.which(name);
  // Every long-lived child (Chrome, the private display, the VNC, the worker) ends with this daemon, however it dies.
  const spawn = tiedSpawn(kernel.spawn);
  // The sign-in window's and the private display's processes and time: kernel.spawn and the kernel clock.
  const processes = {
    spawn,
    clock: kernel.clock,
    platform: host.platform,
    environment: host.environment,
  };

  // ── the agent browser and its worker ─────────────────────────────────────────────────────────────────────────
  const profile = new BrowserProfileStore(host.stateDirectory);
  // One memory of page icons per identity, in RAM only and never shared (worker/icon-memory.ts).
  const iconMemories = new Map<string, IconMemory>();
  const iconMemoryOf = (identity: string): IconMemory => {
    let memory = iconMemories.get(identity);
    if (memory === undefined) {
      // RAM only (nothing on disk); it asks the status's own redaction decision before keeping or showing an icon.
      memory = new IconMemory(admittedBy(kernel.redaction));
      iconMemories.set(identity, memory);
    }
    return memory;
  };
  const display = new XvfbDisplay({
    executable: which('Xvfb'),
    authorityDirectory: profile.displayDirectory,
    processes,
  });
  // The daemon's own facts about when a credential was live and which origins are the app's (docs/pairing.md, "Never show
  // it to an agent"): every agent content act is held to them, by the guard at the tool and route boundaries.
  const protection = protectionWindows({
    now: () => kernel.clock.nowMs(),
    connections: () => ctx.uses.connections.current(),
    windows: [() => ctx.uses.pairingWindow.current(), () => ctx.uses.shareWindow.current()],
  });
  // The worker is a process of its own, as today (lead decision, port-browsers r1): the compiled worker beside the
  // daemon, or Node over the source entry, started through kernel.spawn under a name permissions.spawn declares.
  const command = workerCommand(host.workerProgram(), host.which('node'));
  const startWorker: StartWorker = (args, env) => {
    if ('refused' in command) throw new Error(command.refused);
    return spawn.start(command.program, [...command.args, ...args], { env });
  };
  // Who holds a loopback port, proved from the kernel's `/proc` reads (`kernel.hostFacts`).
  // Only closures over the five reads the prover makes, so the object it holds cannot be cast back to the whole port.
  const hostFacts = kernel.hostFacts;
  const listenerProver = new ProcListenerProver({
    pids: async () => await hostFacts.pids(),
    procFile: async (pid, file) => await hostFacts.procFile(pid, file),
    procSystemFile: async file => await hostFacts.procSystemFile(file),
    procFds: async pid => await hostFacts.procFds(pid),
    procFdLink: async (pid, fd) => await hostFacts.procFdLink(pid, fd),
  });
  // One probe for the proxy test and for the exit a stealth identity's zone and language are read from.
  const proxyProbe = new TunnelProxyProbe({ clock: kernel.clock });
  const poolRouting = new PoolRouting({
    config,
    proxies: () => ctx.uses.proxies.current(),
    state: kernel.state,
    probe: proxyProbe,
  });
  const proxySecrets = async (setting: BrowserProxySetting): Promise<ReadonlyMap<string, string>> =>
    await readProxySecrets(setting, kernelProxyReader(kernel.secrets), PROXY_SECRET_NAMES);
  // Where an identity's profile lives, and what is known of that machine: one read for the agent launch AND the sign-in window.
  const machineOf = (identity: string): string | undefined => config()?.identities?.[identity]?.machine;
  // Remotes (optional): the worker machines linked right now. Off or unbound, every named machine is unknown.
  const machineState = (machine: string): MachineState => ctx.uses.remotes.current()?.state(machine) ?? 'unknown';
  const remote = async (machine: string, launch: string, options?: RemoteOpenOptions) =>
    (await ctx.uses.remotes.current()?.open(machine, 'browser', launch, options)) ?? {
      ok: false as const,
      sentence: `The machine "${machine}" is not reachable: this daemon has no remote machines.`,
    };
  const remoteLaunches = new RemoteLaunches(kernel.clock);
  let stopProxyWatch: (() => void) | undefined;
  kernel.lifecycle.onStop(() => stopProxyWatch?.());

  const launcher =
    seams.launcher ??
    new NodeSessionBrowserLauncher(
      profile,
      startWorker,
      { clock: kernel.clock, spawn, fetch: kernel.fetch, host },
      host.environment,
      undefined,
      {
        workerRefusal: () => ('refused' in command ? command.refused : undefined),
        icons: iconMemoryOf,
        mode: async () => config()?.mode ?? 'headless',
        // An identity's own proxy first, then the pool (its secrets come from Proxies' port), the machine's otherwise. The machine's
        // `${secret:…}` sign-in is read here, at the moment of the launch, to answer the proxy's challenge; a secret it may not read, or
        // that is not held, refuses the launch.
        proxy: async identity => {
          if (config()?.identities?.[identity]?.proxyDirect === true) return undefined;
          const pooled = await poolRouting.route(identity);
          if (pooled !== undefined) return pooled;
          const current = config();
          const setting = current?.identities?.[identity]?.proxy ?? current?.proxy;
          if (setting === undefined && ctx.uses.proxies.current() === undefined && ctx.uses.proxies.enabled() !== false)
            throw new Error(
              'Proxies is enabled but is not serving. This browser will not go direct; check Settings › Proxies.',
            );
          return setting === undefined ? undefined : resolveBrowserProxy(setting, await proxySecrets(setting));
        },
        remoteLaunches,
        remoteInherits: identity => {
          const own = config()?.identities?.[identity];
          return (
            own?.proxyDirect !== true &&
            own?.proxy === undefined &&
            own?.pool === undefined &&
            own?.proxyMode === undefined &&
            config()?.proxy === undefined
          );
        },
        remoteProxy: async (identity, machine) => {
          const current = config();
          const own = current?.identities?.[identity];
          const placement = JSON.stringify([own, current?.proxy]);
          const valid = () => JSON.stringify([config()?.identities?.[identity], config()?.proxy]) === placement;
          if (own?.proxyDirect === true) return { inherited: false, valid };
          if (own?.proxy !== undefined)
            return { proxy: resolveBrowserProxy(own.proxy, await proxySecrets(own.proxy)), inherited: false, valid };
          const pooled = await poolRouting.route(identity);
          if (pooled !== undefined) return { proxy: pooled, inherited: false, valid };
          if (current?.proxy !== undefined)
            return {
              proxy: resolveBrowserProxy(current.proxy, await proxySecrets(current.proxy)),
              inherited: false,
              valid,
            };
          const proxies = ctx.uses.proxies.current();
          if (proxies === undefined) {
            if (ctx.uses.proxies.enabled() !== false)
              throw new Error(
                'Proxies is enabled but is not serving. This browser will not go direct; check Settings › Proxies.',
              );
            return { inherited: true, valid: () => valid() && ctx.uses.proxies.enabled() === false };
          }
          if (proxies.workerProxy === undefined)
            throw new Error(
              'The worker proxy choice cannot be checked. Check Settings › Proxies before launching this browser.',
            );
          // A provider can recover after beforeListen; its first inherited launch must also watch withdrawals.
          stopProxyWatch ??= proxies.onWorkerProxyChange?.(() => remoteLaunches.changed());
          const choice = await proxies.workerProxy(machine);
          const proxy = choice.proxy;
          return {
            inherited: true,
            // The kernel hands every lookup its own live wrapper of the provider, so identity is never compared: the provider must
            // still be serving, and the decision it handed out carries its own lifetime (a stop or any change ends it).
            valid: () => valid() && choice.valid() && ctx.uses.proxies.current() !== undefined,
            onDown: choice.onDown,
            ...(proxy === undefined
              ? {}
              : {
                  proxy: {
                    setting: {
                      url: proxy.url,
                      bypass: [],
                      ...(proxy.credentials === undefined
                        ? {}
                        : {
                            username: `\${secret:${proxy.credentials.username.name}}`,
                            password: `\${secret:${proxy.credentials.password.name}}`,
                          }),
                    },
                    ...(proxy.credentials === undefined
                      ? {}
                      : {
                          credentials: {
                            username: proxy.credentials.username.reveal(),
                            password: proxy.credentials.password.reveal(),
                          },
                        }),
                  },
                }),
          };
        },
        machine: machineOf,
        machineState,
        remote,
        audit: async draft => {
          if (!(await ctx.needs.gate.auditNow(draft)))
            throw new Error('The credential transfer audit was not appended.');
        },
        engine: identity => engineFor(config()?.identities?.[identity]?.engine ?? config()?.engine),
        // Stealth (docs/browser-mode.md): the machine switch in EFFECT (a held `on` is not read) is on, and this identity has not
        // opted out. Its zone and language come from where its proxy exits, and a direct launch keeps the machine's own.
        stealth: async (proxy, identity) => {
          const current = config();
          if (current === undefined || !stealthOn(current, identity)) return undefined;
          if (proxy === undefined) return {};
          return stealthLaunchFor(
            await proxyProbe.locate({
              endpoint: proxyEndpoint(proxy.setting.url),
              ...(proxy.credentials === undefined ? {} : { credentials: proxy.credentials }),
            }),
          );
        },
        display,
        // Any other identity's window browser draws on an X server of its own, taken with it and closed with its Chrome.
        identityDisplay: () =>
          new XvfbDisplay({
            executable: which('Xvfb'),
            authorityDirectory: profile.displayDirectory,
            processes,
          }),
        listenerProver,
        stageDirectory: host.stageDirectory,
        // GAP (card F1931, finding 10): no `ports`, `checkFirewall` or `limits` (today's fyd.ts 8728-8736).
        // - `ports`/`checkFirewall`: Browsers has no read of the machine's `browserPorts` or `browserFirewallFailure`
        //   (Runtimes carries none, and Browsers must not depend on Runtimes to get them), so every launch takes random
        //   ports. That fails safe: nothing is bound at a fixed port, so there is nothing for the loopback firewall to fence
        //   and nothing for its check to refuse.
        // - `limits`: there is no kernel ferret-limits port that wraps a program in the shared browser slice, so the
        //   agent Chrome runs outside the shared browser memory slice docs/ferret-limits.md promises.
      },
    );
  // Who each page signs in, in memory only (I154): ONE ledger, cleared by the runtime whenever an act may have changed
  // it, whoever made it (I155), and read and written by every browser tool.
  const identities =
    seams.identities ??
    new TypedIdentities(
      () => kernel.clock.nowMs(),
      // Which identity's page is on which host, told to Accounts through the Vault (W-124 U6): hosts and keys only.
      new HostTrail(
        report => void vault.pageNoticed?.(report).catch(() => undefined),
        () => new Date(kernel.clock.nowMs()).toISOString(),
      ),
    );

  // Which page a ferret's viewer may still see: a permission whose withdrawal (a takeover, a page closing) is synchronous, so
  // a frame in flight or waiting in a congested socket is invalid the moment it happens. Asks THE rule, `ferretGuard` below.
  const viewerScope = new ViewerScope({
    may: async (ferret, page) =>
      await ferretGuard.check(ferret, ferret, page).then(
        () => true,
        () => false,
      ),
    after: (delay, action) => kernel.clock.after(milliseconds(delay), action),
  });
  // Who holds each page, journaled; built first because a page closing (below) ends what is held on it.
  const history = new Map<string, RecordedSurfaceEvent[]>();
  const control = new SurfaceControl(
    {
      publish: async (sessionId, type, data) => {
        history.set(sessionId, [...(history.get(sessionId) ?? []), { type, data }]);
        const change = PAGE_CHANGES[type];
        const page = (data as { readonly id?: unknown }).id;
        // A person taking a page over withdraws every ferret's permission to watch it, before anything else happens.
        if (type === 'surface.takeover' && typeof page === 'string') viewerScope.revoke(sessionId, page);
        if (change !== undefined && typeof page === 'string')
          kernel.events.publish(PageChanged, { ferret: sessionId, page, change });
      },
      history: async sessionId => history.get(sessionId) ?? [],
    },
    { now: () => kernel.clock.nowMs() },
  );
  // One service per identity (each its own Chrome, idle clock and page list), behind the one surface the rest of Browsers uses.
  const closedPages = {
    ...forgetsClosedPages(control, (sessionId, pageId, lifetime) => {
      identities.closed(pageId, lifetime);
      viewerScope.revoke(sessionId, pageId);
      kernel.events.publish(PageChanged, { ferret: sessionId, page: pageId, change: 'closed' });
    }),
    // A page's title, address or icon moved (the worker said so): the app reads again, and the record carries none of them.
    changed: (sessionId: string, pageId: string): void =>
      kernel.events.publish(PageChanged, { ferret: sessionId, page: pageId, change: 'updated' }),
  };
  const serviceOf = (
    from: BrowserSessionLauncher,
    identity: string,
    quota: BrowserPageQuota,
    idleMs: number,
    /** Whether a ferret in secure browser mode gets pages of its own in it. In a browser that is thrown away with its yes it does not. */
    ownPages = true,
  ): BrowserSessionService =>
    new BrowserSessionService(
      {
        get: async sessionId => {
          const ferret = await ctx.uses.ferrets.current()?.get(sessionId as FerretId);
          return ferret === undefined
            ? undefined
            : { name: ferret.name, ...(ownPages && ferret.secureBrowser === true ? { secureBrowser: true } : {}) };
        },
      },
      from,
      () => kernel.clock.nowMs(),
      {
        timeoutMs: idleMs,
        after: (delay, action) => ({ cancel: kernel.clock.after(milliseconds(delay), action) }),
      },
      // Who a page signs in, and a person's own input in the live picture (one act of the owner, on the list a sign-in run is judged on).
      {
        cleared: (sessionId, pageId) => identities.cleared(sessionId, pageId),
        forget: sessionId => identities.forget(sessionId),
        ownerActed: (_sessionId, pageId) => tabActs.record(pageId, { by: 'owner' }),
      },
      // A page closed, however it closed (a tool, the viewer, the toolbar, the session's end, the browser stopping): what a
      // person held on it ends, and the workspace is woken.
      closedPages,
      identity,
      quota,
    );
  const pages = new IdentityBrowsers({
    make: (identity, quota) => serviceOf(launcher, identity, quota, BROWSER_IDLE_TIMEOUT_MS),
    // The browser of a yes, on another computer: nobody's profile, so it is told none of what belongs to one.
    makeAt: (place, tag, quota) =>
      serviceOf(new PlaceLauncher(place, tag, kernel.clock), tag, quota, BROWSER_IDLE_TIMEOUT_MS, false),
    maxRunning: () => config()?.maxRunning ?? DEFAULT_MAX_RUNNING_IDENTITIES,
    configured: identity => isConfiguredIdentity(config(), identity),
  });
  // Which pages hold a sealed value, and whether a clipboard capture is running: told by Accounts (secure copy's reach), asked by the tools.
  const sealed = new SealedPages({ after: (delay, action) => kernel.clock.after(milliseconds(delay), action) });
  // The ONE gate every agent path to a page's words or pixels asks: the tools, the HTTP action route and the viewer socket.
  const gate = new SealedGate({
    sealed,
    mask: pageMask(kernel.redaction),
  });
  const stream: BrowserStreamOpener = async (sessionId, downstream, who) => {
    let viewer: BrowserViewerStream | undefined;
    // ONE delivery guard for an agent's viewer, both rules in it: no picture while a value is sealed, and only the ferret's
    // own free page. The host asks it as each frame arrives and leaves; the stream before every send, retry and chunk.
    const delivery =
      who.agent && who.ferret !== undefined
        ? allOf([sealedDelivery(gate), scopeDelivery(viewerScope, who.ferret)])
        : undefined;
    const viewerHost = heldViewerHost(kernel, pages, { caller: who.caller, mayType: who.mayType, delivery });
    return {
      open: async () => {
        viewer = await BrowserViewerStream.connect(
          viewerHost,
          sessionId,
          downstream,
          new KernelFrameClock(kernel.clock),
          delivery === undefined ? {} : { delivery },
        );
        // The daemon is who names this display: the screen learns its id here, and never chooses one.
        downstream.send(JSON.stringify({ viewer: viewer.viewerId } satisfies BrowserStreamHello));
        // Says the viewer message of "Picture in Browser" is understood; an older screen reads this text as no hello and goes on.
        downstream.send(PICTURE_WISH_KNOWN_FRAME);
      },
      fromClient: frame => viewer?.fromClient(frame),
      close: () => viewer?.close(),
    };
  };

  // ── the human sign-in window ─────────────────────────────────────────────────────────────────────────────────
  const loginRuntime = new NodeBrowserLoginRuntime({
    display,
    // Any other identity's sign-in window draws on an X server of its own, taken with the window and closed with it.
    identityDisplay: () =>
      new XvfbDisplay({ executable: which('Xvfb'), authorityDirectory: profile.displayDirectory, processes }),
    processes,
    secretsDirectory: profile.browserDirectory,
    x11vncExecutable: which('x11vnc'),
    timeoutExecutable: which('timeout'),
    ports: async () => ({ kind: 'random' }),
    chromeOverride: () => host.environment.FY_CHROME_BIN,
    listenerProver,
  });
  const login = new BrowserLoginWindowService({
    profile,
    runtime: loginRuntime,
    // Only the identity being signed in has its agent browser closed: every other identity's pages stay live.
    closeAgentBrowsers: async identity => await pages.closeIdentity(identity),
    configured: identity => isConfiguredIdentity(config(), identity),
    // A remote identity's profile is never opened here: the same sentence a launch gives, before anything is closed or leased.
    machineRefusal: identity => {
      const machine = machineOf(identity);
      return signInRefusal(identity, machine, machine === undefined ? 'unknown' : machineState(machine));
    },
  });

  // ── the proxy test and state ─────────────────────────────────────────────────────────────────────────────────
  const tester = new BrowserProxyTester({
    saved: async () => config()?.proxy,
    secrets: async setting => await proxySecrets(setting),
    probe: proxyProbe,
    now: () => kernel.clock.nowMs(),
  });

  // ── solving a token check for the owner (B5 D7): only where stealth is in effect, key and cap judged at each solve ──────
  const solving = new CaptchaSolving({
    stealth: () => {
      const current = config();
      return current !== undefined && stealthOn(current);
    },
    solver: new CapSolver({
      fetch: async (url, init) => await kernel.fetch.request(url, init),
      secret: async () => await kernel.secrets.resolve(CAPTCHA_SECRET_NAME),
      ledger: new SpendLedger(kernel.state, () => kernel.clock.now()),
      sleep: async delay => await kernel.clock.sleep(milliseconds(delay)),
    }),
    onPage: async (sessionId, page, work) => await pages.inputOnPage(sessionId, page, work),
    // GAP: the solver is given the browser's proxy only when it has no credentials; the Vault hands Browsers none to give.
    proxy: () => captchaProxyOf(config()?.proxy),
    audit: async draft => await ctx.needs.gate.audit(draft),
    nowMs: () => kernel.clock.nowMs(),
    failed: message => kernel.log.error(message, {}),
  });

  // "What agents may control" is read from core's AgentControlPort on every call; unbound, or an answer that is not a
  // plain yes, refuses (fail closed). ONE policy for the browser tools and the page target.
  const policy = agentControlPolicy(() => ctx.uses.agentControl.current());
  // Accounts' guide to which identity a site lives in and the next step of a login page, told after start (W-124 U7).
  let identityGuide: BrowserIdentityGuide | undefined;
  const recovery = new LoginRecovery({
    guide: () => identityGuide,
    secure: async sessionId => (await ctx.uses.ferrets.current()?.get(sessionId as FerretId))?.secureBrowser === true,
    browser: pages,
    act: machineActOf(kernel.act),
    sleep: async delay => await kernel.clock.sleep(milliseconds(delay)),
    nowMs: () => kernel.clock.nowMs(),
    profileOf: async (ferret, page) => await pages.profileOf(ferret, page),
    landed: (page, url, lifetime) => identities.landed?.(page, url, lifetime),
    // The Vault's ordinary input card on the page: a standing rule types it, else it waits for the owner (never bypassed).
    // The third door: the Vault's one request for a saved account, lent the turn this recovery holds (it is built just below).
    whole: async ask => await signInDoors.whole(ask),
    raise: async (ferret, raise) => {
      const made = await vault.raiseInput(ferret as FerretId, raise);
      if (!made.ok) return { outcome: 'refused', settled: Promise.resolve('refused') };
      const open = (state: string | undefined): boolean => state === 'pending' || state === 'delivering';
      const state = await vault.inputState(made.value);
      if (!open(state))
        return { outcome: state === 'delivered' ? 'filled' : 'refused', settled: Promise.resolve('refused') };
      // The sign-in turn on this profile is kept until the owner's card is delivered, refused, expired or cancelled.
      // HOW it ended is carried on: only a delivered card is an answer. Refused, expired and cancelled stop the recovery,
      // and so does the cap (a poll that ran out says nothing about the owner).
      const settled = settledWhen({
        open: async () => open(await vault.inputState(made.value)),
        sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
        pollMs: INPUT_SETTLE_POLL_MS,
        capMs: INPUT_SETTLE_CAP_MS,
      }).then(async (ended): Promise<'answered' | 'refused' | 'timeout'> => {
        if (ended === 'timeout') return 'timeout';
        return (await vault.inputState(made.value).catch(() => undefined)) === 'delivered' ? 'answered' : 'refused';
      });
      return { outcome: 'asked', settled, request: String(made.value) };
    },
  });
  const machineWindow: MachineWindowPorts = {
    allowed: async ferret => (await policy.allows(ferret, 'browser')) === true,
    // The ferret's session, the profile's identity, opened `local`: not the ferret's page, so it never lists or drives it.
    open: async ({ ferret, identity, url }) => {
      const page = await pages.openPage(ferret, MACHINE_WINDOW, { url, openedBy: { by: 'local' }, identity });
      return { id: page.id, lifetime: pages.pageLifetime?.(page.id) };
    },
    close: async (ferret, page) => {
      // A site's session may last only as long as the browser: it stays for the ferret's own page, until its idle clock.
      await pages.closePage(ferret, page, undefined, true).catch(() => undefined);
    },
    control: (ferret, page, lifetime) => tools.machineControl(ferret, page, lifetime),
    recovery,
  };
  // ONE SIGN-IN AS ONE REQUEST: the two doors into the Vault's run (a ferret's `browser_request_input` on a page the reader proves is a
  // sign-in step, and `sign_in` with no saved account), the drive behind both, and what is done to a tab meanwhile.
  const signInDoors = new SignInDoors({
    vault: () => vault,
    guide: () => identityGuide,
    profileOf: async (ferret, page) => await pages.profileOf(ferret, page),
    secure: async ferret => {
      const found = await ctx.uses.ferrets.current()?.get(ferret as FerretId);
      return found === undefined || found.secureBrowser === true;
    },
    acts: tabActs,
    tabOf: ({ ferret, page, identity }) =>
      new RecoveryPage(
        pages,
        signInReader,
        { sessionId: ferret, page, identity, from: '', origin: '' },
        tools.machineControl(ferret, page, pages.pageLifetime(page)),
      ),
    phone: async (ferret, page) => {
      // A provider's "approve on your phone" view is a phone page with or without the number it shows (1 to 3 digits).
      const read = (await target.adapter.pushNumber(ferret as FerretId, page))?.read;
      if (read?.provider === undefined) return undefined;
      const number = read.number?.value;
      return number !== undefined && /^\d{1,3}$/u.test(number) ? { number } : {};
    },
    // Both looks go through the page input target, the one that types: the same frame and node id is the same box.
    boxes: async (ferret, page, named) => {
      const seen = await target.adapter.observe(
        ferret as FerretId,
        { kind: 'page', key: page },
        named.map((element, at) => ({ id: `f${at}`, element })),
      );
      if (!seen.ok || seen.facts.kind !== 'page') return undefined;
      return {
        lifetime: seen.facts.pageLifetime,
        navigationId: seen.facts.navigationId,
        boxes: seen.facts.fields.map(field => ({ frameId: field.frameId, backendNodeId: field.backendNodeId })),
      };
    },
    why: word => kernel.log.info(`sign-in: no run opened: ${word}`, {}),
    sleep: async delay => await kernel.clock.sleep(milliseconds(delay)),
    nowMs: () => kernel.clock.nowMs(),
    window: machineWindow,
  });
  // The change-password window (W4-1b) is the machine's own page too: opened `local`, read through the guarded recovery reader and
  // written only through the page input target. A second window (incognito) proves the new password with a fresh sign-in.
  const machineChangeWindow: MachineChangePorts = {
    allowed: machineWindow.allowed,
    open: async ({ ferret, identity, url, incognito, boundOrigin }) => {
      const page = await pages.openPage(ferret, MACHINE_WINDOW, {
        url,
        openedBy: { by: 'local' },
        identity,
        ...(incognito === true ? { incognito: true as const } : {}),
        boundOrigin,
      });
      return { id: page.id, lifetime: pages.pageLifetime?.(page.id) };
    },
    close: machineWindow.close,
    control: machineWindow.control,
    pageOf: (ask, control) =>
      changePageOf({ browser: pages, act: machineActOf(kernel.act), adapter: target.adapter })(ask, control),
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
  };
  // The owner's question when a ferret finds no Chrome: the SAME look a launch makes, read when asked and never kept.
  const chromeQuestion = new ChromeQuestion({
    asks: () => ctx.uses.asks.current(),
    chromeHere: () => chromeIsHere(host, host.environment),
    override: () => host.environment.FY_CHROME_BIN,
    ferretName: async ferret => (await ctx.uses.ferrets.current()?.get(ferret as FerretId))?.name,
    computerName: () => kernel.identity.daemonName,
    clock: kernel.clock,
    failed: error =>
      kernel.log.error('the question about a missing Chrome could not be raised or closed', {
        reason: error instanceof Error ? error.message : 'unknown',
      }),
  });
  // A person's refused launch says so when this computer has no Chrome right now: no program named, and the launch's own look finds none.
  const noChromeNow = (): boolean =>
    (host.environment.FY_CHROME_BIN ?? '').trim() === '' && !chromeIsHere(host, host.environment);
  const tools = new BrowserTools({
    chromeQuestion,
    browser: pages,
    recovery,
    control,
    kernel,
    policy,
    files: rootFiles(kernel.roots, nodeStagedFiles(host.uploadDirectory, kernel.clock)),
    binaryName: 'fy',
    protection,
    typedIdentities: identities,
    // Where page scripts ran and what a ferret did to a page, told to the Vault's sign-in lock (lead DECISIONS-2 #5,
    // I98–I100; today's `scriptedOrigins` and `loginActs`).
    scriptedOrigins: {
      running: () => vault.scriptRunning?.() ?? (() => undefined),
      scriptedOn: scriptHost => vault.scriptedOn?.(scriptHost),
    },
    pageActs: { acted: (sessionId, script) => vault.pageActed?.(sessionId as FerretId, script) },
    captcha: solving,
    sealed: gate,
    // A takeover ends a secure paste still waiting for that page (the Vault refuses it now, P2-5).
    takeovers: { landed: async (sessionId, keys) => await vault.pageTakenOver?.(sessionId as FerretId, keys) },
    tabActs,
    signInHolds: signInDoors.tabs,
  });
  // A ferret on its whole-browser routes and the viewer socket passes the one rule its page tools pass (a refusal keeps its
  // code), and is shown only its own pages.
  const ferretGuard: FerretBrowserGuard = {
    check: async (ferret, target, pageId) =>
      await refusing(async () => await tools.guardFerretBrowser(ferret, target, pageId)),
    owned: async (ferret, target, rows) =>
      await tools.ferretOwnedPages(ferret, target, rows as Parameters<typeof tools.ferretOwnedPages>[2]),
  };
  // The `page` input target and the four tools that type into a page or hand it over, on the same checks as the rest.
  const target = pageTarget({
    kernel,
    pages: {
      inputOnPage: (ferret, key, work) => pages.inputOnPage(ferret, key, work),
      profileOf: async (ferret, key) => await pages.profileOf(ferret, key),
      isTakenOver: (ferret, page) => tools.isTakenOver(ferret, page),
    },
    // The Browsers switch, at the one boundary every write into a page on a ferret's behalf passes (S2): the same policy,
    // which reads the port fresh per call and never captures it, because the port binds after build.
    control: policy,
    host: pageToolHost(tools),
    identities,
    vault: {
      raiseInput: async (ferret, raise) =>
        raise.target.kind === 'page' && pages.standsAway(ferret, raise.target.key)
          ? err(NOT_THERE)
          : await vault.raiseInput(ferret, raise),
    },
    // Approve on your phone: the raise is the Vault's, answered by Accounts (docs/input-requests.md).
    approvals: new VaultPageApprovals(() => vault),
    acts: { acted: (ferret, script) => vault.pageActed?.(ferret, script) },
    signIn: signInDoors,
  });

  // ── handing a link to this computer's own browser (G27) ──────────────────────────────────────────────────────
  const openUrl = new OpenUrlService({
    launcher: seams.opener ?? new KernelDetachedLauncher(kernel.spawn, host.environment),
    audit: { record: async draft => await ctx.needs.gate.audit(draft) },
    nowMs: () => kernel.clock.nowMs(),
    platform: host.platform,
  });

  // The ONE stealth switch: its real changes are audited, a held `on` only once confirmed.
  const cancelStealthAudit = auditStealthSwitch({
    read: () => config()?.stealth ?? 'off',
    watch: listener => kernel.config.watch(manifest.data.config[0] as ConfigFileDef<BrowsersConfig>, listener),
    record: async draft => await ctx.needs.gate.audit(draft),
    failed: error =>
      kernel.log.error('the stealth switch audit record was not written', {
        reason: error instanceof Error ? error.message : 'unknown',
      }),
  });

  // An identity that leaves its worker (its machine or proxy changed, or it was removed) has its browser closed there, so its
  // proxy sign-in does not stay in that worker's memory until the idle clock.
  const cancelLeavingRemotes = closeLeavingRemotes({
    read: config,
    watch: listener => kernel.config.watch(manifest.data.config[0] as ConfigFileDef<BrowsersConfig>, listener),
    close: async (identity, sentence) => await pages.closeIdentity(identity, sentence),
    failed: error =>
      kernel.log.error('a remote browser could not be closed after its identity left the worker', {
        reason: error instanceof Error ? error.message : 'unknown',
      }),
  });

  // A ferret that ended keeps no browser running (`pages/ended.ts`): its pages close, except one a person holds or a screen watches.
  const ended = new EndedBrowsers({
    release: async ferret =>
      await pages.releaseSession(
        ferret,
        undefined,
        async pageId => (await control.takeoverOf(ferret, { surface: 'browser', id: pageId })) !== undefined,
      ),
    stateOf: async ferret => (await ctx.uses.ferrets.current()?.get(ferret as FerretId))?.state,
    after: (delay, action) => kernel.clock.after(milliseconds(delay), action),
  });

  kernel.lifecycle.onStop(async () => {
    chromeQuestion.stop();
    ended.stop();
    cancelStealthAudit();
    cancelLeavingRemotes();
    await pages.closeAll().catch(() => undefined);
    await loginRuntime.close().catch(() => undefined);
  });

  // ── secure copy's reach (docs/secure-copy.md), for Accounts alone ─────────────────────────────────────────────
  const secureCopy = secureCopyReach({ tools, pages, gate });

  return {
    beforeListen: async () => {
      // Asks may bind only after the build: an item still open from before a restart is looked for now, and never awaited here.
      chromeQuestion.start();
      stopProxyWatch = ctx.uses.proxies.current()?.onWorkerProxyChange?.(() => remoteLaunches.changed());
    },
    routes: {
      ...pageRoutes(kernel, login, pages, ferretGuard, protection, gate, noChromeNow),
      ...proxyRoutes({ tester, state: () => pages.overview() }),
      ...identityRoutes({
        config,
        state: identity => pages.identityState(identity),
        stop: async identity => await pages.closeIdentity(identity),
        lastUsedAt: async identity => await profile.lastUsedAt(identity),
      }),
      ...controlRoutes(tools),
      ...systemOpenRoutes(openUrl),
    },
    sockets: {
      'GET /v1/ferrets/:ferretId/browser/stream': streamSocket(kernel.redaction, pages, stream, ferretGuard, gate),
    },
    doctor: {
      // GAP (ports-pending, Browsers): no row yet. Browsers cannot read the machine's `browserPorts` (Runtimes carries none
      // today, and Browsers must not depend on Runtimes to get it), so it shows nothing rather than guess. Wire the row
      // (`readLoopbackFirewall` over the marker) when Runtimes carries `browserPorts`, without Browsers depending on Runtimes.
      'loopback-firewall': loopbackFirewallDoctor(async () => undefined),
    },
    tools: withAddressRuleTools({ ...toolHandlers(tools), ...target.tools }),
    provides: {
      browsers: perNeeder(
        (needer): BrowsersApi => ({
          // For Accounts alone: its `account_hint {name}` names the site the ferret's own page is on. The gate is asked
          // inside the tool service, live on every call (never a switch read once and kept).
          ...(needer.id === 'accounts'
            ? {
                copy: secureCopy,
                profiles: { profileOf: (ferret: FerretId, key: string) => pages.profileOf(ferret, key) },
                signIn: {
                  run: async ask => await machineSignIn(machineWindow, ask),
                  fresh: async ask => await signInDoors.fresh(ask),
                  change: async ask => await machineChange(machineChangeWindow, ask),
                  verify: async ask => await machineVerify(machineChangeWindow, ask),
                },
                pageAddressOf: async (ferret: FerretId, name: string) => await tools.pageAddressOf(ferret, name),
                identities: {
                  guide: (guide: BrowserIdentityGuide) => {
                    identityGuide = guide;
                  },
                },
              }
            : {}),
          // For worker-access alone, which holds the owner's yeses: a browser on another computer.
          ...(needer.id === 'worker-access'
            ? {
                places: {
                  open: async (ferret, place, { name, url }) =>
                    !SurfaceNameSchema.safeParse(name).success
                      ? {
                          ok: false,
                          sentence: `A page is named with small letters, digits and dashes, 32 at most: not ${name}.`,
                        }
                      : await tools
                          .openAt(
                            ferret,
                            name,
                            async openedBy => await pages.openAt(place, ferret, name, { url, openedBy }),
                          )
                          .then(
                            () => ({ ok: true as const }),
                            (error: unknown) => ({
                              ok: false as const,
                              sentence: error instanceof Error ? error.message : 'The page did not open there.',
                            }),
                          ),
                  end: async (key, sentence) => await pages.endAt(key, sentence),
                },
              }
            : {}),
          state: async () => pages.overview(),
          // For Logins alone: whether this host shares its loopback ports with other local users. GAP (ports-pending,
          // Browsers): Browsers cannot read the machine's `browserPorts`, so it says `shared: true`, which fails closed (no
          // automatic move to the fixed link). Wire the real fact when Runtimes carries `browserPorts`, without Browsers
          // depending on Runtimes (a hook/slot Runtimes fills, or Logins asking Runtimes directly).
          ...(needer.id === 'logins' ? { browserPorts: async () => ({ shared: true }) } : {}),
          // Ids and names only, for any caller and whatever the switches say. NEVER add a page's address here (#42 SF2):
          // this read asks no "What agents may control › Browsers" switch, so Accounts' `account_hint {name}` would show an
          // agent its page's host while Browsers is off. The address waits for its own Browsers-owned read that asks
          // `AgentControlPort` and refuses with `agentControlRefusal('browser')`: that is `pageAddressOf`, just below.
          pagesOf: async ferret => {
            const status = await pages.status(ferret);
            return status.pages.map(page => ({
              id: page.id,
              ...(page.name === undefined ? {} : { name: page.name }),
              ...(page.incognito === true ? { incognito: true as const } : {}),
            }));
          },
          // The pages the owner has a hand in (asked, or taken over), live ones only. Ids and names, never an address; a record
          // or a list that cannot be read throws (the Warden then holds the ferret, it never reads "none").
          pagesWithOwner: async ferret => {
            const control = await tools.controlView(ferret);
            const withOwner = new Set([...control.asked, ...control.takeovers].map(entry => entry.id));
            const status = await pages.status(ferret);
            return status.pages
              .filter(page => withOwner.has(page.id))
              .map(page => ({
                id: page.id,
                ...(page.name === undefined ? {} : { name: page.name }),
                ...(page.incognito === true ? { incognito: true as const } : {}),
              }));
          },
          // The Warden's remedy for a browser left under a ferret's pane: its tree read again now, through Terminals.
          closeLeftoverBrowsers: async ferret =>
            await closeLeftoverBrowsers(ferret, {
              terminals: () => ctx.uses.terminals.current(),
              terminate: spawnTerminate(kernel.spawn),
            }),
        }),
      ),
    },
    hooks: {
      'input.targets:page': target.adapter,
      'reference.catalog:%browser': new BrowsersReferenceMenu(pages, kernel.redaction),
      // What a launch says about stealth: FY_BROWSER_STEALTH is 1 only while the machine switch is on in effect.
      'launch.parts': () => [{ id: 'browsers', item: browserLaunchPart(config) }],
      'ferret.changed': payload => ended.changed(payload),
    },
  };
}
