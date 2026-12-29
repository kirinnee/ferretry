import {
  harnessFallbackDirectories,
  liveRepliesOn,
  type FerretId,
  type RuntimeModelChoice,
} from '@ferretry/core-ferrets/contract';
import type { ConfigCollectionDef, ConfigFileDef } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { milliseconds, seconds } from '@ferretry/std';
import { codexLoginProvider, harnessProgramOf, launchStanding } from '@ferretry/plugin-logins/contract';
import { selectedComponents } from '@ferretry/plugin-runtimes/contract';
import manifest from '../manifest.ts';
import {
  CODEX_CONFIG,
  CODEX_DISCOVERY,
  CODEX_FAST_CATALOG,
  CODEX_HOOKS,
  CODEX_LAUNCH_SETTINGS,
  CODEX_ROLLOUTS,
  CODEX_SETTINGS,
  type HooksItem,
  type SettingsItem,
  CodexUpdateFinished,
  type CodexApi,
  type Discovery,
  type HarnessConfig,
  type RecordedLaunch,
  HarnessConfigSchema,
} from '../contract/index.ts';
import { codexPlaceRule } from './lib/one-pair.ts';
import { codexHarness } from './adapters/codex-harness.ts';
import { SNAPSHOT_FOLDER } from './lib/provider-flags.ts';
import { removeSnapshotFolder } from './lib/snapshot-folder.ts';
import { sweepStoppedSnapshots } from './lib/snapshot-sweep.ts';
import { CodexAppServerLink } from './adapters/app-server-link.ts';
import { CodexProtocolConnections } from './adapters/protocol-threads.ts';
import { appServerSocketPath } from './lib/app-server/launch.ts';
import { CODEX_DIALOG_RULES } from './dialog-rules.ts';
import { HostCodexFacts } from './adapters/facts.ts';
import { AnotherFy } from './adapters/another-fy.ts';
import { HostPrograms } from './adapters/host-programs.ts';
import { NpmCodexLatest } from './adapters/npm-latest.ts';
import { packageRunner } from './adapters/package-run.ts';
import { HostCodexProbe } from './adapters/probe.ts';
import { HostReportHooksCheck } from './adapters/report-hooks-check.ts';
import { CodexAppServerCatalog } from './adapters/app-server-catalog.ts';
import { HeldFastCatalog } from './adapters/held-catalog.ts';
import {
  codexRuntimeSwitch,
  codexUpdateRoutes,
  followCredentialEnds,
  HarnessUpdateService,
  locateCodex,
} from './lib/index.ts';
import { codexDoctor } from './lib/doctor.ts';
import {
  CATALOG_LOADING,
  CODEX_NOT_FOUND,
  fastLaunchVerified,
  fastStartDecision,
  openaiFallbackChoices,
} from './lib/fast-mode.ts';
import { codexHooksSource, codexSettingsSource } from './lib/profile-components.ts';
import { pinIsStale, verifiedPinnedCodexPath } from './lib/pinned.ts';
import { codexRuntimesKit } from './lib/runtimes-kit/index.ts';
import { codexInstallKit } from './lib/runtimes-kit/install.ts';
import { codexProjectApprovals } from './lib/project-approvals.ts';
import { codexSettingsPut } from './features/host-import/index.ts';
import { selectedSettings, settingsMcpNames, settingsOmittedNames } from './lib/settings.ts';

/** The one job that reads the held catalog: once at boot, then each time a fast start finds it missing or stale. */
const CATALOG_JOB = 'codex-fast-catalog';
/** The job that installs a newer pin over the earlier one a daemon update left in use, and when it starts after serve. */
const PIN_REFRESH_JOB = 'codex-pin-refresh';
const SNAPSHOT_SWEEP_JOB = 'codex-snapshot-sweep';
const SNAPSHOT_SWEEP_DELAY = seconds(45);
const PIN_REFRESH_DELAY = seconds(30);
/**
 * When the boot read starts: a few seconds after serve, on the MAIN lane (O8-4). It used to wait for the worker lane, which
 * opens two minutes after serve, so every fast Codex start in a boot's first two minutes was refused as "still loading".
 * The read is one short child (about a second; the app-server exchange is capped at 10 s), so it does not need to wait.
 */
const CATALOG_BOOT_DELAY = seconds(5);
/** The job that asks the Codex on this host about Ferretry's report hooks, so that already the first ferret carries them. */
const HOOKS_CHECK_JOB = 'codex-report-hooks-check';
const HOOKS_CHECK_DELAY = seconds(5);

export default implementDaemon(manifest, {
  build(ctx) {
    const { kernel } = ctx;
    const host = new HostPrograms(kernel.spawn);

    // `config/harness-codex.yaml`, read each time so an edit is seen on the next look.
    const paths = () =>
      HarnessConfigSchema.parse(kernel.config.file(CODEX_CONFIG as ConfigFileDef<HarnessConfig>) ?? {});
    /**
     * Whether Ferretry may read the owner's own `~/.codex` history: `hostHistory` in that file, asked LIVE at every call and
     * failing CLOSED. A file that is invalid or cannot be read is OFF, even when an earlier good version (or the default)
     * said on: `ConfigPort.file` keeps answering that last good value, so the file's own state is asked first.
     * An edit that would turn it back ON waits for the owner (the tighter value stays in effect), so `held` reads that value.
     */
    let saidHidden = false;
    const hostHistoryOn = (): boolean => {
      if (kernel.config.fileState(CODEX_CONFIG as ConfigFileDef<HarnessConfig>).state === 'invalid') {
        if (!saidHidden) {
          saidHidden = true;
          kernel.log.warn(
            "harness-codex.yaml cannot be read, so Codex's conversations from this computer stay hidden until it is fixed.",
          );
        }
        return false;
      }
      saidHidden = false;
      return paths().hostHistory;
    };
    let home: Promise<string> | undefined;
    const homeDirectory = async (): Promise<string> => {
      home ??= host.environment('HOME').then(value => value ?? '');
      return await home;
    };
    const locate = async () => {
      const configured = paths();
      return await locateCodex(
        { binary: configured.binary, searchPaths: configured.searchPaths },
        host,
        await homeDirectory(),
        harnessFallbackDirectories({
          home: await homeDirectory(),
          platform: await host.platform(),
          xdgStateHome: await host.environment('XDG_STATE_HOME'),
        }),
        async () => await verifiedPinnedCodexPath(kernel),
      );
    };

    const probeHome = kernel.roots.root('agent-homes', { subfolder: 'probe' }).resolve('');
    if (!probeHome.ok) throw new Error(`Codex's probe home could not be placed: ${probeHome.error}`);
    const probe = new HostCodexProbe(
      kernel.spawn,
      host,
      probeHome.value,
      undefined,
      kernel.lifecycle.signal,
      new HostReportHooksCheck({
        spawn: kernel.spawn,
        clock: kernel.clock,
        workspace: kernel.roots.root('agent-homes', { subfolder: 'hooks-check' }),
        runnable: path => host.runnable(path),
        environment: name => host.environment(name),
        clientVersion: manifest.version,
        warn: message => kernel.log.warn(message),
        signal: kernel.lifecycle.signal,
      }),
    );

    const service = new HarnessUpdateService({
      homeDirectory,
      locate,
      facts: new HostCodexFacts(host),
      probe,
      latest: new NpmCodexLatest(kernel.fetch, kernel.clock, 'ferretry'),
      executables: host,
      run: packageRunner(kernel.spawn, kernel.clock, host),
      nowMs: () => kernel.clock.nowMs(),
      checks: true,
    });

    // Looking is when discovery is recorded: what was found, never anything read from Codex's sign-in files.
    const view: CodexApi['view'] = async () => {
      const seen = await service.view();
      const found: Discovery = {
        format: 1,
        checkedAt: kernel.clock.now(),
        location: seen.location,
        installed: seen.installed,
        method: seen.method,
      };
      await kernel.state.write(CODEX_DISCOVERY, found);
      return seen;
    };
    const discovery: CodexApi['discovery'] = async () => {
      const read = await kernel.state.read(CODEX_DISCOVERY);
      return read.ok ? read.value : undefined;
    };

    // The live model catalog a fast start is judged against, HELD so a start never waits for it. The last good read is
    // kept in this plugin's own state (the model list only) and loaded here, so a start right after a boot decides from it
    // at once. It is read at boot and then only when a fast start finds the held copy missing or older than five minutes
    // (the job is kicked, fire and forget); the child runs on the main lane a few seconds after serve, honours the stop signal, and lives in its own
    // created folder under `agent-homes` with a scrubbed environment and a throwaway HOME — never the daemon user's real
    // HOME, so never `~/.codex` (GAP(codex): it is the login-less catalog, declared in ports-pending.json).
    const appServer = new CodexAppServerCatalog({
      spawn: kernel.spawn,
      clock: kernel.clock,
      clientName: 'ferretry',
      clientVersion: manifest.version,
    });
    const catalog = new HeldFastCatalog({
      workspace: kernel.roots.root('agent-homes', { subfolder: 'catalog' }),
      environment: name => host.environment(name),
      locate,
      read: async (binary, cwd, env, signal) => await appServer.models(binary, cwd, env, signal),
      nowMs: () => kernel.clock.nowMs(),
      now: () => kernel.clock.now(),
      fallback: async () => {
        const view = await ctx.uses.logins.current()?.models();
        return view === undefined ? undefined : openaiFallbackChoices(view);
      },
      load: async () => {
        const read = await kernel.state.read(CODEX_FAST_CATALOG);
        return read.ok ? read.value : undefined;
      },
      save: async file => {
        await kernel.state.write(CODEX_FAST_CATALOG, file);
      },
      requestRefresh: () => kernel.jobs.kick(CATALOG_JOB),
      warn: message => kernel.log.warn(message),
    });
    void catalog.loaded();
    // Ticking Codex on a machine that has none installs Ferretry's pinned copy (`lib/pinned.ts`).
    const installKit = codexInstallKit(kernel, async path => {
      const seen = await probe.version(path);
      return seen.state === 'ok' ? seen.version : undefined;
    });
    // A daemon update that moves the pin leaves the earlier verified copy in use (discovery still finds it); this puts the new
    // pin over it a little after boot. A machine that never installed the pinned copy has nothing stale and does nothing.
    kernel.jobs.add({
      id: PIN_REFRESH_JOB,
      schedule: { onceAfterStart: true, delay: PIN_REFRESH_DELAY },
      run: async () => {
        if (await pinIsStale(kernel)) await installKit.installer.run();
      },
    });
    // Once after boot: the old shell-snapshot files of every STOPPED ferret go (they may hold a login's key; never a running ferret's).
    kernel.jobs.add({
      id: SNAPSHOT_SWEEP_JOB,
      schedule: { onceAfterStart: true, delay: SNAPSHOT_SWEEP_DELAY },
      run: async () => {
        const homes = kernel.roots.root('agent-homes');
        const base = homes.resolve('');
        if (!base.ok) return;
        const result = await sweepStoppedSnapshots({
          homes: async () => await homes.list(base.value),
          has: async ferret => {
            try {
              const own = kernel.roots.root('agent-homes', { ferret: ferret as FerretId, subfolder: ferret });
              const at = own.resolve(SNAPSHOT_FOLDER);
              return at.ok && (await own.lstat(at.value)) !== undefined;
            } catch {
              return false;
            }
          },
          stopped: async ferret => (await ctx.uses.ferrets.current()?.get(ferret as FerretId))?.state === 'stopped',
          clear: async ferret => {
            try {
              const own = kernel.roots.root('agent-homes', { ferret: ferret as FerretId, subfolder: ferret });
              return await removeSnapshotFolder(own);
            } catch {
              return false;
            }
          },
        });
        if (result.cleared > 0)
          kernel.log.info('Codex ferrets: old shell snapshots of stopped ferrets removed', {
            looked: result.looked,
            cleared: result.cleared,
          });
      },
    });
    kernel.jobs.add({
      id: CATALOG_JOB,
      schedule: { onceAfterStart: true, delay: CATALOG_BOOT_DELAY },
      run: async signal => await catalog.refresh(signal),
    });
    // The answer is kept by `probe` per executable, exactly as when a launch asks: this only asks before the first one does.
    // The child runs on in the background; a check that could not be made is made again by a later launch.
    kernel.jobs.add({
      id: HOOKS_CHECK_JOB,
      schedule: { onceAfterStart: true, delay: HOOKS_CHECK_DELAY },
      run: async () => {
        const location = await locate();
        if (location.outcome === 'located') await probe.launchVersion(location.path, kernel.clock);
      },
    });

    const start: typeof service.start = async request => {
      const result = await service.start(request);
      void service
        .settled()
        .then(async () => {
          const job = (await service.view()).job;
          if (job?.state === 'finished')
            kernel.events.publish(CodexUpdateFinished, {
              outcome: job.report.outcome,
              finishedAt: job.report.finishedAt,
            });
        })
        .catch(() => kernel.log.warn('Codex update completion could not be reported'));
      return result;
    };
    const routes = codexUpdateRoutes({ view, start });

    // Shared by drafts and protocol turn operations; lazy after restart, and bound only to a proved launch thread.
    const protocolThreads: CodexProtocolConnections = new CodexProtocolConnections({
      generation: async ferret => {
        const recorded = await kernel.state.read(CODEX_LAUNCH_SETTINGS, ferret);
        if (!recorded.ok) throw new Error('Codex launch identity could not be read');
        // Live protocol launches recorded before launch ids existed still recover; their next launch writes a new id.
        return recorded.value?.channel === 'protocol' ? (recorded.value.launchId ?? 'unidentified') : undefined;
      },
      resolve: async ferret => {
        const live = async () => {
          const current = await ctx.uses.ferrets.current()?.get(ferret);
          return current !== undefined && current.state !== 'stopped' && current.state !== 'starting';
        };
        // A daemon restart has no in-memory release fence. A recorded launch alone never proves a live process.
        if (!(await live())) return undefined;
        const recorded = await kernel.state.read(CODEX_LAUNCH_SETTINGS, ferret);
        if (!recorded.ok || recorded.value?.channel !== 'protocol') return undefined;
        const proof = await harness.provedConversation?.(ferret);
        if (proof === undefined) return undefined;
        const home = kernel.roots.root('agent-homes', { ferret, subfolder: ferret }).resolve('');
        if (!home.ok || home.value !== proof.home) return undefined;
        const location = await locate();
        if (location.outcome !== 'located') return undefined;
        if (!(await live())) return undefined;
        return { threadId: proof.id, home: home.value, binary: location.path };
      },
      open: (binding, ferret) =>
        new CodexAppServerLink({
          spawn: kernel.spawn,
          clock: kernel.clock,
          binary: binding.binary,
          socketPath: appServerSocketPath(binding.home),
          threadId: binding.threadId,
          env: { CODEX_HOME: binding.home },
          forFerret: ferret,
          clientName: manifest.id,
          clientVersion: manifest.version,
        }),
    });
    kernel.lifecycle.onStop(() => protocolThreads.close());

    // Ferrets whose current launch proves nothing (its record could not be committed, or its pane is being stopped): the
    // harness adds them, `recordedLaunch` answers nothing for them.
    const uncommitted = new Set<string>();
    const harness = codexHarness({
      kernel,
      uncommitted,
      // Where another `fy` lies in a usual place, a launch pins the ferret's PATH over Codex's shell snapshot (`lib/pane-path.ts`).
      // Built at the look, not at boot: the client's name is read from the identity then.
      anotherFy: {
        where: async () => await new AnotherFy(host, kernel.identity.binaries.client, kernel.clock).where(),
      },
      bwrapBeside: executable =>
        executable.endsWith('/bin/codex')
          ? host.runnable(`${executable.slice(0, -'/bin/codex'.length)}/codex-resources/bwrap`)
          : Promise.resolve(false),
      protocol: {
        threads: protocolThreads,
        liveReplies: () => liveRepliesOn(kernel),
      },
      // A pane draft's capture: the ferret's own pane through Ferrets' harness seam (read late: Ferrets takes this harness).
      replyPane: async ferret => {
        const read = await (await ctx.uses.ferrets.current()?.harness?.(ferret))?.replyPane?.();
        return read?.ok === true ? read.value : undefined;
      },
      // Changing a running ferret's model, effort or fast mode. The models are the held catalog's (the same list a fast
      // start is judged against), read without spawning anything; a catalog not yet held is a stated failure, never an
      // empty list. GAP(codex): that catalog is read without the ferret's login, so it is the list Codex advertises to
      // nobody in particular, not this account's own.
      runtimeSwitch: codexRuntimeSwitch({
        choices: {
          get: async () => {
            await catalog.loaded();
            catalog.refreshIfStale();
            const held = catalog.held();
            if (held === undefined) throw new Error(catalog.binaryMissing() ? CODEX_NOT_FOUND : CATALOG_LOADING);
            // Never changed by anyone after it is read, so the contract's mutable arrays are safe to hand it.
            return held as readonly RuntimeModelChoice[];
          },
        },
        sleeper: { sleep: async delay => await kernel.clock.sleep(milliseconds(delay)) },
        binaryName: 'fy',
      }),
      // The argv's paid tier is verified against the held catalog here, at the launch, not only when the start was judged.
      fastVerified: async model => {
        await catalog.loaded();
        return fastLaunchVerified(model, catalog.held());
      },
      selected: async runtime => await selectedComponents(ctx.uses.runtimes.current(), runtime),
      loginStanding: async launch =>
        await launchStanding(
          { logins: ctx.uses.logins.current(), runtimes: ctx.uses.runtimes.current() },
          launch,
          codexPlaceRule,
        ),
      loginOf: async ferret => (await ctx.uses.ferrets.current()?.get(ferret))?.login,
      // The channel the runtime resolves to NOW (its file's `channel`, Codex's measured protocol and the Live replies switch,
      // `resolveChannel`), asked at every launch; anything unreadable is the plain TUI.
      channel: async runtime => {
        if (runtime === undefined) return 'typed';
        const views = await ctx.uses.runtimes.current()?.catalog();
        return views?.find(view => view.id === runtime || view.name === runtime)?.channel?.resolved ?? 'typed';
      },
      // A login's own model provider and key (a DeepSeek key made in the app): read from its template at every launch, the same builder
      // its runtime's wrapper uses (`codexLoginProvider`). The login is the ferret's own, else the one of the runtime it runs on.
      loginProvider: async (login, runtime) => {
        const logins = ctx.uses.logins.current();
        if (logins === undefined) return undefined;
        const templates = await logins.environmentTemplates();
        // Templates first: when no login has a Codex provider of its own (most machines), Runtimes is never asked.
        if (!templates.some(template => codexLoginProvider(template) !== undefined)) return undefined;
        let id = login;
        if (id === undefined && runtime !== undefined) {
          const views = await ctx.uses.runtimes.current()?.catalog();
          id = views?.find(view => view.id === runtime || view.name === runtime)?.credential.id;
        }
        if (id === undefined) return undefined;
        return codexLoginProvider(templates.find(template => template.id === id));
      },
      locate,
      probe,
      // The owner's yes of 2026-12-22 to Ferretry's own four, approved by their exact text and place (docs/harness-dialogs.md).
      signalHooksTrusted: () => true,
      permissionMode: () => paths().permissionMode,
      historyHome: async () => {
        const home = await homeDirectory();
        return home === '' ? undefined : `${home}/.codex`;
      },
      hostHistory: hostHistoryOn,
      update: { view, start, settled: () => service.settled() },
    });

    // Ids and numbers only: the route, the launch's identity and where in its conversation file it began. Never settings, paths
    // or fingerprints. A launch whose own record could not be committed answers nothing, whatever record is still on disk.
    const recordedLaunch = async (ferret: FerretId): Promise<RecordedLaunch | undefined> => {
      if (uncommitted.has(ferret)) return undefined;
      const record = await kernel.state.read(CODEX_LAUNCH_SETTINGS, ferret);
      if (!record.ok || record.value === undefined || uncommitted.has(ferret)) return undefined;
      const { channel, launchId, rollout } = record.value;
      // The launch the rollout binding was written for is the newest one (it is written first). A record of another launch
      // is an earlier one's left behind by a commit that failed, and a daemon restart forgets the in-memory mark for it.
      const binding = await kernel.state.read(CODEX_ROLLOUTS, ferret);
      if (!binding.ok || launchId === undefined || binding.value?.launchId !== launchId) return undefined;
      return {
        ...(channel === undefined ? {} : { channel }),
        ...(launchId === undefined ? {} : { launchId }),
        ...(rollout === undefined ? {} : { rollout }),
      };
    };

    return {
      routes,
      // Which `codex` this host runs and by which rule (today's `codex` row), by the same location every start uses.
      doctor: { 'codex-paths': codexDoctor(locate) },
      // `approvedProjectServers` is always `not-taken` (Codex takes no `.mcp.json` server's sign-in, as today); MCP
      // answers `not-taken` for a Codex launch without asking, so this is the contract's answer, not MCP's gate.
      provides: { codex: { view, discovery, approvedProjectServers: codexProjectApprovals, recordedLaunch } },
      hooks: {
        // MCP allocates wrapper aliases against every launch writer's names, never the private setting values.
        'mcp.launch-names': () => [
          {
            id: 'codex',
            item: {
              omittedNames: (key: string, ferret: string) =>
                key === 'codex' ? settingsOmittedNames(harness, ferret) : new Set<string>(),
              reservedNames: async (harness: string, runtime: string | undefined) => {
                if (harness !== 'codex') return new Set<string>();
                const { settings } = await selectedComponents(ctx.uses.runtimes.current(), runtime);
                return settingsMcpNames(
                  selectedSettings(
                    kernel.config.collection(CODEX_SETTINGS as ConfigCollectionDef<SettingsItem>),
                    settings,
                  ),
                );
              },
            },
          },
        ],
        // The Warden's read of the screens this plugin draws (it has no nudge to add: a declined Codex screen says nothing).
        'warden.dialog-rules.codex:dialog-rules': { rules: CODEX_DIALOG_RULES },
        // Conversation's read of this launch's record (a pane ferret's pending call is live only if this launch wrote it).
        'conversation.launch-record:codex': { recordedLaunch },
        // Runtimes' read of the `settings` components a profile names for Codex: this plugin's own items, live, no cache.
        'runtimes.components.settings.codex:components': {
          ...codexSettingsSource(
            () => kernel.config.collection(CODEX_SETTINGS as ConfigCollectionDef<SettingsItem>),
            listener => kernel.config.watch(CODEX_SETTINGS, listener),
            {
              ...codexRuntimesKit,
              // The mode Runtimes' launch facts show: the file a launch reads, live.
              permissionMode: () =>
                kernel.config.file(CODEX_CONFIG as ConfigFileDef<HarnessConfig>)?.permissionMode === 'auto'
                  ? 'auto'
                  : 'skip',
              // Ticking Codex on a machine that has none installs Ferretry's pinned copy (`lib/pinned.ts`).
              ...installKit,
            },
          ),
          // The setup import's write of a Codex settings component: this plugin's own file, create only.
          put: codexSettingsPut(kernel.config),
        },
        'runtimes.components.hooks.codex:components': codexHooksSource(
          () => kernel.config.collection(CODEX_HOOKS as ConfigCollectionDef<HooksItem>),
          listener => kernel.config.watch(CODEX_HOOKS, listener),
        ),
        'start.decide': async input => {
          // Only a fast Codex start looks at the catalog; any other start is answered without touching it.
          if (input.harness !== 'codex' || input.fast !== true) return fastStartDecision(input, () => undefined);
          await catalog.loaded();
          catalog.refreshIfStale();
          return fastStartDecision(
            input,
            () => catalog.held(),
            () => catalog.binaryMissing(),
            () => catalog.fallbackChoices(),
            () => catalog.retryInMs(),
          );
        },
        'harnesses:codex': harness,
        'logins.harness-programs:codex': { locate: async () => harnessProgramOf(await locate()) },
      },
      // A ferret that stopped, or a login that was revoked, takes the sign-in out of the home it was linked into.
      subscribers: followCredentialEnds(harness.credentials),
    };
  },
});
