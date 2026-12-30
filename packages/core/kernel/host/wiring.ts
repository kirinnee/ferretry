import type { Manifest } from '../manifest/types.ts';
import { httpsWebIO } from './public-web/adapters/https.ts';
import { publicWeb } from './public-web/lib/get.ts';
import { systemClock } from './adapters/clock.ts';
import { nodeFs } from './adapters/node-fs.ts';
import { homedir, hostname } from 'node:os';
import { platformRootPinner } from './adapters/pinned/index.ts';
import { bunSpawn, bunWebSockets, bunWorkers, globalFetch } from './adapters/process.ts';
import { ownTranscriptRoots, realHostedAdapters } from './hosted/adapters/real.ts';
import { scratchPort } from './scratch.ts';
import { nodeHostFacts } from './adapters/host-facts.ts';
import { nodeSelfCounters } from './adapters/self-counters.ts';
import { hostProcessFacts } from './adapters/process-facts.ts';
import { helperChannelPort } from './helper-channel.ts';
import { machinePressure } from './adapters/machine-pressure.ts';
import { readDiskSpace } from './disk-pressure.ts';
import { configTreeEvents, type FileEvents, nodeFileEvents } from './adapters/file-events.ts';
import { workerLoopWatchdog } from './adapters/loop-watchdog.ts';
import { PROC_CPU_PRESSURE_PATH, PROC_MEMORY_PRESSURE_PATH, procIoPressure } from './adapters/proc-io-pressure.ts';
import { launchGuardFor } from './adapters/launch-guard.ts';
import { neutralLaunchFactsFor } from './adapters/neutral-launch-facts.ts';
import { NodeGzip } from './adapters/node-gzip.ts';
import { updateHostFor } from './adapters/update-host.ts';
import { createConfigFiles } from './config/index.ts';
import { heldMakersFile, heldMakersStore } from './config/held-makers.ts';
import { ferretAsksFile, ferretAsksStore } from './config/ferret-asks-state.ts';
import { ferretUndoFile, ferretUndoStore } from './config/ferret-undo-state.ts';
import type { ConfigJudge, HostAdapters, HostConfig, PluginStateHandle } from './host.ts';
import { type LogSink, scopedLog } from './log.ts';
import { nodeExecutableProbe } from './adapters/executable.ts';
import { hostProcessTable, PS_SYSTEM_DIRECTORIES } from './adapters/process-table.ts';
import { whichCommand } from './which.ts';
import {
  createNodeHostFs,
  createStatePort,
  acquireHomeLock,
  type HostFs as StateFs,
  openPluginState,
  pluginStateRoot,
} from './state/index.ts';
import { removeLeftoverScratch } from './state/leftover-scratch.ts';
import { UpgradeTracker } from './state/upgrade.ts';
import type { SlowJsonRead } from './state/readers.ts';
import type { PrivatePin } from './state/state-port.ts';
import type { Clock, HostFactsPort, Log, StateDamage } from '../contract/ports.ts';
import type { StateUpgradeRuntime, UpgradeEvent } from './state/upgrade.ts';
import type { ConfigDef } from '../contract/define.ts';

const random = (): string => crypto.randomUUID();

/**
 * §7.6 step 3 for one plugin: bring every single file that has an upgrade step to this release's format (CORE-76: a
 * JSON document inline, a journal in the background between the Pacer's turns, a core piece waits for it), then check
 * every declared single file's format (a collection's members wait for their first read and the background
 * `state-check` job). A file that cannot be used makes the plugin damaged: it answers `store_damaged` naming each
 * file. Nothing is ever moved aside; `fy plugin reset` is the owner's act.
 */
export function stateOpener(
  home: string,
  fs: StateFs,
  clock: Clock,
  log: Log,
): (manifest: Manifest, pin?: PrivatePin, upgrade?: StateUpgradeRuntime) => PluginStateHandle {
  // This start: what is older was written by a daemon that is gone (the home's lock is held by this one).
  const startedAtMs = clock.nowMs();
  return (manifest, pin, runtime) => {
    const files = manifest.data?.state ?? [];
    // One tracker for both ports this handle holds: an upgrade the first one starts is the second one's too.
    const tracker = new UpgradeTracker();
    const upgrade = {
      tracker,
      ...(runtime === undefined ? {} : { pacing: runtime.pacing }),
      told: (event: UpgradeEvent): void => {
        if (event.phase === 'started')
          log.info('saved data is being upgraded', { plugin: manifest.id, file: event.file });
        else if (event.phase === 'finished')
          log.info('saved data was upgraded', { plugin: manifest.id, file: event.file, slices: event.slices });
        else
          log.warn('saved data could not be upgraded', {
            plugin: manifest.id,
            file: event.file,
            reason: event.damage.reason,
          });
      },
    };
    const listeners = new Set<(damage: readonly StateDamage[]) => void>();
    const changed = (damage: readonly StateDamage[]): void => {
      for (const listener of listeners) listener(damage);
    };
    // One meter for every port this handle ever holds: the one `open()` swaps in is the one a plugin really uses.
    const onSlowJsonRead = (event: SlowJsonRead): void =>
      log.warn('a json state document was slow to read and parse', { plugin: manifest.id, ...event });
    let port = createStatePort({
      home,
      pluginId: manifest.id,
      files,
      fs,
      clock,
      onSlowJsonRead,
      upgrade,
      ...(pin === undefined ? {} : { pin }),
    });
    return {
      get port() {
        return port;
      },
      open: async () => {
        // A leftover that cannot be looked at or removed is no reason not to start.
        const leftovers = await removeLeftoverScratch({
          root: pluginStateRoot(home, manifest.id),
          files,
          fs,
          startedAtMs,
        }).catch(() => []);
        if (leftovers.length > 0)
          log.info('removed what a hard stop left of a write', { plugin: manifest.id, files: leftovers.join(', ') });
        // A core piece does not serve until its saved data is at this release's format (Gate and Vault fail closed
        // meanwhile); a plugin answers from the first second, and only the journal being upgraded answers `upgrading`.
        const failed = await port.upgradeAtOpen({ wait: manifest.core === true });
        const opening = await openPluginState({
          home,
          pluginId: manifest.id,
          files,
          fs,
          // Boot looks at the single files only; a collection's members are checked at their first read and by the
          // background `state-check` job (CORE-70), so a boot over 10,000 ferrets answers at once.
          members: 'top-level',
          upgrade: { running: new Set(tracker.running.keys()), failed },
        });
        for (const damage of opening.narrowed)
          log.warn('a state file uses its narrower refusal', {
            plugin: manifest.id,
            file: damage.file,
            reason: damage.reason,
          });
        port = createStatePort({
          home,
          pluginId: manifest.id,
          files,
          fs,
          clock,
          onSlowJsonRead,
          upgrade,
          initialDamage: opening.damaged,
          initialNarrowed: opening.narrowed,
          ...(pin === undefined ? {} : { pin }),
          changed,
          report: ({ damage, policy }) =>
            log.warn('a state file cannot be read', {
              plugin: manifest.id,
              file: damage.file,
              reason: damage.reason,
              policy,
            }),
        });
        // The served port's view: it holds `initialDamage` plus a background upgrade that failed while the top-level files were being read.
        return port.damaged();
      },
      checkPage: (cursor, limit) => port.checkPage(cursor, limit),
      revalidateIoDamage: () => port.revalidateIoDamage(),
      countMembers: () => port.countMembers(),
      onDamageChanged: listener => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      narrowed: () => port.narrowed(),
      close: async () => undefined,
    };
  };
}

/**
 * The config service over the home's files. With `fileEvents` the watcher reads the tree when a folder reports an
 * event (and on its slow backstop); without, it polls every second, as a suite with no platform watcher does.
 */
export function configService(
  home: string,
  fs: StateFs,
  clock: Clock,
  log: Log,
  binary: string,
  fileEvents?: FileEvents,
) {
  return (
    declarations: readonly { readonly plugin: string; readonly def: ConfigDef }[],
    judge?: ConfigJudge,
    etagKey?: Uint8Array,
    startsOff?: ReadonlySet<string>,
    titles?: ReadonlyMap<string, string>,
  ): HostConfig => {
    const service = createConfigFiles({
      home,
      defs: declarations,
      fs,
      clock,
      log,
      binary,
      ...(judge === undefined ? {} : { judge }),
      ...(etagKey === undefined ? {} : { etagKey }),
      ...(startsOff === undefined ? {} : { startsOff }),
      ...(titles === undefined ? {} : { titles }),
    });
    return {
      port: plugin => service.port(plugin),
      secretReferences: plugin => service.secretReferences(plugin),
      credentialRecordReferences: plugin => service.credentialRecordReferences(plugin),
      heldMakers: () => heldMakersStore(createStatePort({ home, pluginId: 'kernel', files: [heldMakersFile], fs })),
      ferretAsks: () => ferretAsksStore(createStatePort({ home, pluginId: 'kernel', files: [ferretAsksFile], fs })),
      ferretUndo: () => ferretUndoStore(createStatePort({ home, pluginId: 'kernel', files: [ferretUndoFile], fs })),
      writer: () => service.writer(),
      status: () => service.status(),
      acknowledge: (path, text) => service.acknowledge(path, text),
      reload: () => service.reload(),
      publishSchemas: () => service.publishSchemas(),
      startWatching: () =>
        service.startWatching(
          fileEvents === undefined ? undefined : configTreeEvents(fileEvents, () => service.directories()),
        ),
      onStateChange: listener => service.onStateChange(listener),
    };
  };
}

/** The disk reader and, when the limit is above 0, the watchdog thread (started when the host asks, one per boot). */
function loopHealthFor(
  clock: Clock,
  watchdogLimitMs: number,
  home: string,
  facts: HostFactsPort,
): NonNullable<HostAdapters['loopHealth']> {
  return {
    pressure: machinePressure,
    disk: () => readDiskSpace(facts, home),
    diskSpace: () => facts.diskSpace(home),
    machine: { cpus: facts.cpus, totalMemoryBytes: facts.totalMemoryBytes },
    ioPressure: procIoPressure(clock),
    stalls: {
      cpu: procIoPressure(clock, PROC_CPU_PRESSURE_PATH),
      memory: procIoPressure(clock, PROC_MEMORY_PRESSURE_PATH),
    },
    ...(watchdogLimitMs > 0
      ? { watchdog: () => workerLoopWatchdog({ limitMs: watchdogLimitMs, nowMs: clock.nowMs, prefix: 'fyd ' }) }
      : {}),
  };
}

/** The real adapters `fyd` boots with. The environment a spawned child sees is only what the host names. */
export function realAdapters(
  home: string,
  logSink: LogSink,
  options: {
    readonly binary: string;
    readonly childEnv?: Readonly<Record<string, string>>;
    /** The allow-listed non-secret names `git` and `gh` children get (see `toolEnvironment`). */
    readonly toolEnv?: Readonly<Record<string, string>>;
    /** The two names `systemctl` / `systemd-run` children get to reach the user manager (see `managerEnvironment`). */
    readonly managerEnv?: Readonly<Record<string, string>>;
    /** The names a SEALED child (a secure copy's command capture) inherits (see `sealedEnvironment`). */
    readonly sealedEnv?: Readonly<Record<string, string>>;
    /**
     * Turns the loop-health tick on (see `HostAdapters.loopHealth`): the disk reader, and the watchdog thread unless
     * `watchdogLimitMs` is 0 (`FYD_WATCHDOG_SECONDS=0`).
     */
    readonly loopHealth?: { readonly watchdogLimitMs: number };
    /** The release this build carries, for `kernel.updateHost`; absent, no plugin can launch an update. */
    readonly release?: string;
  },
): HostAdapters {
  const clock = systemClock();
  const log = scopedLog(logSink, 'kernel');
  const stateFs = createNodeHostFs();
  const fileEvents = nodeFileEvents(clock);
  const hostFacts = nodeHostFacts({
    launchGuard: launchGuardFor({ home, binary: options.binary }),
    neutralLaunch: neutralLaunchFactsFor(),
  });
  return {
    clock,
    logSink,
    fs: nodeFs(random),
    random,
    state: stateOpener(home, stateFs, clock, log.child('state')),
    config: configService(home, stateFs, clock, log.child('config'), options.binary, fileEvents),
    fileEvents,
    spawn: bunSpawn(
      options.childEnv ?? {},
      undefined,
      options.toolEnv ?? {},
      options.sealedEnv ?? {},
      options.managerEnv ?? {},
    ),
    hosted: realHostedAdapters({
      release: options.release,
      environment: { ...options.childEnv, ...options.managerEnv },
      transcriptRoots: ownTranscriptRoots(homedir(), home),
      tools: options.toolEnv ?? {},
    }),
    fetch: globalFetch(),
    publicWeb: publicWeb(httpsWebIO(clock)),
    workers: bunWorkers(),
    websocket: bunWebSockets(),
    hostname: () => hostname(),
    ownerHome: () => homedir(),
    // Today's lookup: the daemon's own PATH, read at each call (`Bun.which(name, { PATH: process.env.PATH })`).
    searchPath: () => process.env.PATH,
    // `kernel.paths.locate`: the ONE override variable a manifest declared (`FY_CLOUDFLARED`), read at each call.
    operatorVariable: name => process.env[name],
    executable: nodeExecutableProbe,
    pinner: platformRootPinner(),
    scratch: scratchPort(),
    hostFacts,
    ...(options.loopHealth === undefined
      ? {}
      : { loopHealth: loopHealthFor(clock, options.loopHealth.watchdogLimitMs, home, hostFacts) }),
    selfCounters: nodeSelfCounters(),
    helperChannel: helperChannelPort({
      uid: process.getuid?.() ?? -1,
      facts: hostProcessFacts(),
    }),
    // Today's Codex stopper's table: `/proc` on Linux, the kernel's own `ps` (system folders, then PATH) elsewhere.
    processTable: hostProcessTable({
      platform: process.platform,
      uid: process.getuid?.() ?? -1,
      self: process.pid,
      parent: process.ppid,
      locatePs: async () =>
        await whichCommand('ps', { path: process.env.PATH, directories: PS_SYSTEM_DIRECTORIES }, nodeExecutableProbe),
    }),
    compressor: new NodeGzip(),
    ...(options.release === undefined
      ? {}
      : { updateHost: updateHostFor({ home, binary: options.binary, release: options.release }) }),
    homeLock: async lockedHome => await acquireHomeLock({ home: lockedHome, binary: options.binary }),
  };
}

/** One JSON line per record to `logs/fyd.log`. Fields are names and ids only. */
export function fileLogSink(append: (line: string) => void): LogSink {
  return record => append(`${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`);
}

/**
 * The words of every manifest instruction, as the compiled `fyd` carries them: the generated `instructions.ts` holds one
 * bundled text import per declared `instructions/<file>.md` (`scripts/gen/registries.ts`), keyed `<plugin id>/<path>`. The
 * kernel snapshot asks for them through `HostOptions.instructionText`; a plugin or path the map does not hold answers
 * `undefined` and that instruction is left out, never guessed.
 *
 * The import path is a LITERAL for the same reason `fyd.ts` imports its registry that way: `bun build --compile` bundles only
 * an import it can read.
 */
export async function bundledInstructionText(): Promise<(plugin: string, path: string) => string | undefined> {
  const { instructionTexts } = (await import('../src/generated/instructions.ts')) as {
    readonly instructionTexts: Readonly<Record<string, string>>;
  };
  return (plugin, path) => instructionTexts[`${plugin}/${path}`];
}
