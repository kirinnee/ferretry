import { createMachineLoopMeter as createLoopMeter, type MachineLoopHealth } from './machine-loop.ts';
import { join, relative } from 'node:path';
import type {
  BinaryNames,
  BoundAddress,
  ContractSurface,
  HostFactsPort,
  FileEventsPort,
  HelperChannelPort,
  SelfCountersPort,
  UpdateHostPort,
  Clock,
  ConfigFilesWriter,
  ConfigPort,
  FetchPort,
  KernelPorts,
  SpawnPort,
  StateDamage,
  StatePort,
  WebSocketPort,
  WorkersPort,
} from '../contract/ports.ts';
import { type Instant, milliseconds } from '@ferretry/std';
import { notBuiltSummary } from '../contract/doctor.ts';
import { decideHome, HOME_PLUGINS_FILE, HOME_PLUGINS_TEXT } from '../contract/home.ts';
import type {
  AgentControlReader,
  InputHolds,
  OutputGuard,
  Admission,
  Redaction,
  WorkFolders,
} from '../contract/bound.ts';
import {
  AdmissionPort,
  AgentControlPort,
  type ChildEnvironment,
  type ChildEnvironmentOpener,
  ChildEnvironmentPort,
  SecretResolverPort,
  type SecretResolver,
  InputHoldsPort,
  OutputGuardPort,
  RedactionPort,
  WorkFoldersPort,
} from '../contract/bound.ts';
import type { ConfigDef, PortToken } from '../contract/define.ts';
import { ApiError, type ApiRequest, type ApiResponse, errorResponse } from '../contract/http.ts';
import { BUILD_TIME } from '../contract/build-time.ts';
import { bootBuild } from './build-identity.ts';
import { hostLinksAtBoot } from './link/lib/boot.ts';
import type { ConfigStatus } from './config/service.ts';
import { type ConfigFileMove, configChangedPayload } from './config/state-change.ts';
import { CONFIG_FILE_READ, configFrameShown } from './config/bus-frame.ts';
import type { heldMakersStore } from './config/held-makers.ts';
import { ferretAsks } from './config/ferret-asks.ts';
import { memoryFerretAsks, type FerretAsksStore } from './config/ferret-asks-state.ts';
import { type FerretUndoStore, memoryFerretUndo } from './config/ferret-undo-state.ts';
import { HeldRequestAsksPort, heldRequests } from './config/held-requests.ts';
import { SET_MAX_WAIT_MS, SET_QUIET_MS } from './config/held-sets.ts';
import { claimedOwnSaves, configWriteJudge } from './config/own-save.ts';
import { CORE_IDS, type FerretId, type PluginId } from '../contract/ids.ts';
import { runBeforeListenHooks } from './before-listen.ts';
import { type BootPhases, createBootPhases } from './boot-phases.ts';
import { type HomeLockLease, StateHomeLockedError } from './state/home-lock.ts';
import {
  Carriers,
  ConfigChanged,
  type DoctorCheck,
  type DoctorFinding,
  DoctorChecks,
  MemoryBudgets,
  FerretAsksChanged,
  PluginsChanged,
} from '../contract/kernel.ts';
import { KERNEL_REFUSALS } from '../contract/refusals.ts';
import { delegateFor } from './delegate.ts';
import type { PostBuildSnapshot } from '../contract/snapshot.ts';
import type {
  DaemonContext,
  DaemonHalf,
  DaemonImplementation,
  DoctorRun,
  ToolHandler,
  ToolResult,
} from '../manifest/implement.ts';
import type { Manifest, Needer, ToolDecl } from '../manifest/types.ts';
import { RetentionConfigFile } from '../contract/retention-config.ts';
import { savedView } from './saved-view.ts';
import kernelManifest, {
  HostConfigFile,
  PluginsConfig,
  pluginsYamlSaysOn,
  WORK_PLUGINS,
  type PluginsYaml,
} from '../plugin.ts';
import { createActRunner, MintedIdRegistry } from './act.ts';
import type { HostFs } from './adapters/node-fs.ts';
import { bindDirectory } from './bound-directory.ts';
import { bindProgram, checkDirectory, gatedOverrides, gatedPaths, gatedWhich, stateHomeHolding } from './paths.ts';
import { type ExecutableProbe, handleReaders, locateCommand, whichCommand, whichForCommand } from './which.ts';
import { bypass } from './bypass/bypass.ts';
import { turnedBack } from './bypass/open.ts';
import { runInCall } from './call-scope.ts';
import { mayWritePin } from './pin-authority.ts';
import { loadDataPlugins } from './data-plugins.ts';
import { configOwnedKinds, type InstalledItems, installedItemReach, itemReach } from './items.ts';
import {
  admitCall,
  Dispatcher,
  type MountedMemberRoute,
  type MountedRoute,
  type MountedSocket,
  notServing,
  type Owner,
  type Serving,
} from './dispatch.ts';
import { EventBus } from './events.ts';
import { DEFAULT_RECHECK_MS, type PlaceBudget, type TruncationWatcher } from './fence-index.ts';
import { dependentsOf, type GraphRefusal, planGraph } from './graph.ts';
import { type Deadline, HookEngine } from './hooks.ts';
import { liveMode, modeDown, SESSION_MODE_KEYS } from './session-modes.ts';
import {
  type InventoryEntry,
  type InventorySurfaces,
  inventorySurfacesOf,
  type KernelHalfSources,
  kernelRoutes,
  kernelSockets,
  kernelTools,
} from './kernel-half.ts';
import { JobRunner } from './jobs.ts';
import { claimedSegmentsOf } from './router.ts';
import { inventoryEntry } from './plugin-inventory.ts';
import { createPacer, createSliceLog } from './pacer.ts';
import type { ResponseCompressor } from './compression.ts';
import { pluginsYamlLine, readAcceptedPlugins, writeAcceptedPlugins } from './accepted-plugins.ts';
import { listenerPorts } from './listener-ports.ts';
import { PluginLifecycle } from './lifecycle.ts';
import { RetentionRegistry } from './retention.ts';
import { switchDeletingOff, wireRetention } from './retention/wire.ts';
import { livePort } from './live-port.ts';
import { KERNEL_NEEDER, neederOf, ProvidedPerNeeder } from './needer.ts';
import { guardedToolResult } from './tool-result.ts';
import { type LogSink, scopedLog } from './log.ts';
import { nameUnnamedMachine } from './machine-name.ts';
import { noWebSockets } from './adapters/process.ts';
import { outboundSecretTransport } from './adapters/outbound-secret.ts';
import { declaredSecrets, exactNetworkHosts, ownSecretsPort } from './secrets.ts';
import { NO_HOST_FACTS } from './no-host-facts.ts';
import { undeclaredHostFacts } from './adapters/host-facts.ts';
import { NO_SELF_COUNTERS, undeclaredSelfCounters } from './adapters/self-counters.ts';
import { loggedHelperChannel, NO_HELPER_CHANNEL, undeclaredHelperChannel } from './helper-channel.ts';
import { NO_FILE_EVENTS, polledOnly, undeclaredFileEvents } from './adapters/file-events.ts';
import { BUSY_AGE_MS, describeLoopStall, startLoopTicks } from './loop-health.ts';
import { tapFs, tapSpawn, WorkFeed } from './work-feed.ts';
import { type UpdateHostFiles, undeclaredUpdateHost } from './adapters/update-host.ts';
import { PRODUCT_BINARIES } from './binaries.ts';
import { hostProgramLines } from './doctor-programs.ts';
import { descriptorReachNote } from './descriptor-reach.ts';
import { overlayFenceNotes } from './fence-overlay.ts';
import { doctorReport, StoreWatch } from './doctor-report.ts';
import { createIdentitySigner, signerFor } from './session/signer.ts';
import { relayDirectoryFrom } from './relay-directory.ts';
import { type DaemonTimings, DEFAULT_DAEMON_TIMINGS } from './session/timings.ts';
import {
  allowDetachedSpawn,
  hostPermitted,
  effectivePermissions,
  openChildEnvironments,
  refusedPermission,
  restrictFetch,
  restrictSpawn,
  type ResolverOf,
  restrictWebSocket,
  workersFor,
} from './permissions.ts';
import { allowSlices } from './slices.ts';
import type { HostStatePort, PrivatePin } from './state/state-port.ts';
import { pacedUpgrade, type StateUpgradeRuntime } from './state/upgrade.ts';
import { type StateCheckHandle, wireStateCheck } from './state-check.ts';
import { openPrivateSaves, type PinReport, pinCreated, settlePrivateSaves, touchesPrivate } from './fence-guard.ts';
import { openHome, probeHome } from './home.ts';
import { type HostedAdapters, hostedAtBoot } from './hosted/index.ts';
import { receiptDoctorLines } from './receipts/doctor-lines.ts';
import { ExactlyOnce } from './receipts/exactly-once.ts';
import { RECEIPT_FILE_NAME, RECEIPTS_WORKER_URL, ReceiptsFile } from './receipts/receipts-db.ts';
import { openWorkerDb, type SettlingWorkerDb } from '../worker-db/index.ts';
import { composePrivateFiles, privacyRefusals } from '../manifest/privacy.ts';
import { ensureInternalRootBases, ensureWorktreesBase, ownFolderSpellings, rootsPortFor } from './roots.ts';
import { NO_PROCESS_TABLE, type ProcessTable, processesPortFor } from './processes.ts';
import { PinRegistry } from './pins.ts';
import { dedupedWarnings, describeRefusal, onceEach, type RefusalNote } from './refusal-log.ts';
import { describeFailure, failureKey, type FailureNote } from './responses.ts';
import { FsError, type SessionRootPinner, unsupportedPlatform } from '../contract/pinned.ts';
import type { PathsPort, ScratchPort } from '../contract/ports.ts';
import { publicWebFor } from './public-web/index.ts';

const NO_PINNER: SessionRootPinner = {
  pin: async () => {
    throw unsupportedPlatform(process.platform);
  },
};
const NO_SCRATCH: ScratchPort = {
  open: async () => {
    throw new FsError('unsupported', 'this daemon was started with no scratch folders');
  },
};
import { buildSnapshot, type DataPluginManifest } from './snapshot.ts';
import { hostCodexHomeOf } from './shared-credentials.ts';
import { configEtagKey } from './config/etag.ts';
import { type DaemonIdentity, daemonNameOf, loadIdentity } from './identity.ts';
import {
  createSessionLayer,
  type SessionCrypto,
  type SessionLayerHost,
  WebCryptoSessionCrypto,
} from './session/index.ts';

/** What the store opens for one plugin (the store slice's `openPluginState`). */
export interface PluginStateHandle extends StateCheckHandle {
  readonly port: StatePort;
  /** Checks every declared single file's format (§9.3; a collection's members are checked later, CORE-70); answers the damage found. */
  open(): Promise<readonly StateDamage[]>;
  close(): Promise<void>;
  /** The real state port reports both subsystem damage and a successful repair synchronously. */
  onDamageChanged?(listener: (damage: readonly StateDamage[]) => void): () => void;
  narrowed?(): readonly StateDamage[];
}

/** Everything IO the host is given. `fyd` wires the real ones; the test host wires in-memory ones. */
/** The config service the host drives (`host/config`'s `createConfigFiles`). */
export interface HostConfig {
  port(plugin: string): ConfigPort;
  /** The writer over every declared file; Gate alone receives it. Absent: Gate gets none. */
  writer?(): ConfigFilesWriter;
  /** What every declared file stands at (`GET /v1/config/status`, `config_read`). Absent: none can be listed. */
  status?(): ConfigStatus;
  reload(): Promise<void>;
  /**
   * The daemon's own text of a file, said before the first load: exactly that text is accepted (see the config service). REQUIRED, not
   * optional: a wiring that lost it would let a new home's own file be held for a yes, silently (it did, once); a double that does
   * not care says so with an empty function of its own.
   */
  acknowledge(path: string, text: string): void;
  /** Writes the editors' JSON Schema for every declared file under `config/.schema/`. Absent: none is written. */
  publishSchemas?(): Promise<void>;
  startWatching?(): () => void;
  /**
   * Every declared file of every plugin that moved on disk or in state at a reload, with its plugin: what the host
   * publishes as `kernel.config-changed`. Absent: the event is never published. Answers the cancel.
   */
  onStateChange?(listener: (plugin: string, move: ConfigFileMove) => void): () => void;
  /** The `${secret:NAME}` names a plugin's own files in effect name. Absent: none, so `kernel.secrets` refuses. */
  secretReferences?(plugin: string): ReadonlySet<string>;
  /** The same names, from the plugin's credential-record defs alone (what a provider counts as its own). Absent: none. */
  credentialRecordReferences?(plugin: string): ReadonlySet<string>;
  /** Who made each held file, kept across a restart (`state/kernel/held-makers.json`). Absent: kept nowhere, each file is asked about alone after a restart. */
  heldMakers?(): ReturnType<typeof heldMakersStore>;
  /** What ferrets asked the owner for, kept across a restart (`state/kernel/ferret-asks.json`). Absent: kept in memory only. */
  ferretAsks?(): FerretAsksStore;
  /** What an Undo would put back, kept for a few seconds across a restart (`state/kernel/ferret-undo.json`). Absent: kept in memory only. */
  ferretUndo?(): FerretUndoStore;
}

/**
 * How often the kept index of the home's private places is looked at again (§7.7, `host/fence-index.ts`): a private file
 * created or replaced is pinned within this long, which is also the longest one can be reached under a second name.
 */
const PRIVATE_RECHECK_MS = DEFAULT_RECHECK_MS;

/** Gate's judge of a plugin's own loosening config write, as the config service asks it. */
export type ConfigJudge = (input: {
  readonly plugin: string;
  readonly path: string;
  readonly removal: boolean;
  readonly sentences: readonly string[];
  /** Only a `ConfigPort.writeAsCaller` sets it: `sentences` are the secret references the edit adds. */
  readonly secretAdd?: true;
  /** Only a `ConfigPort.writeAsOwner` sets it: a passkey is asked for before the write instead of holding it. */
  readonly ownSave?: true;
  /** Only a def's `heldForAgents` sets it: no passkey, only whether the ambient call is a person (`sentences` is empty). */
  readonly agentCall?: true;
}) => boolean;

export interface HostAdapters {
  readonly clock: Clock;
  readonly logSink: LogSink;
  readonly fs: HostFs;
  readonly random: () => string;
  /** `pin`: how a create of a private place is pinned by identity before it returns (§7.7); absent, none is. */
  readonly state: (manifest: Manifest, pin?: PrivatePin, upgrade?: StateUpgradeRuntime) => PluginStateHandle;
  /** The config service over every started plugin's declared files (§7.2); reloaded once before build. */
  readonly config: (
    declarations: readonly { readonly plugin: string; readonly def: ConfigDef }[],
    judge?: ConfigJudge,
    /** The key of every config etag, derived from the daemon's identity (`config/etag.ts`); absent, a per-service one. */
    etagKey?: Uint8Array,
    /** The plugins that are off without a line of their own (`Manifest.startsOff`). */
    startsOff?: ReadonlySet<string>,
    /** The name a person reads for each plugin (`Manifest.title`). */
    titles?: ReadonlyMap<string, string>,
  ) => HostConfig;
  /** Starts the hosted processes (the Tail host) at boot; absent, none starts. */
  readonly hosted?: HostedAdapters;
  /** Unrestricted; the host narrows each to the manifest's `permissions`. */
  readonly spawn: SpawnPort;
  readonly fetch: FetchPort;
  readonly workers: WorkersPort;
  /** Unrestricted WebSocket clients; the host narrows them per plugin. Absent: every dial is refused. */
  readonly websocket?: WebSocketPort;
  /** The machine's host name, for the daemon name. Absent: `Ferretry daemon`. */
  readonly hostname?: () => string;
  /** The owner's home directory (`homedir()`), for `kernel.paths.home()`. Absent: the process's `HOME`, else `/`. */
  readonly ownerHome?: () => string;
  /** The daemon's inherited `PATH`, for `kernel.paths.which`. Absent: only the caller's own folders are searched. */
  readonly searchPath?: () => string | undefined;
  /** Whether a path is a regular file this process may execute, for `kernel.paths.which`. Absent: nothing is found. */
  readonly executable?: ExecutableProbe;
  /**
   * The operator's value of ONE environment variable, for `kernel.paths.locate`'s override; only ever asked for a name
   * the calling manifest declared in `permissions.whichOverrides`. Absent: no override is ever set.
   */
  readonly operatorVariable?: (name: string) => string | undefined;
  /** `kernel.hostFacts` (`/proc`, `/sys`). Absent: every read refuses. */
  readonly hostFacts?: HostFactsPort;
  /**
   * Turns the loop meter's 10 ms tick on (the daemon's composition root does; a suite that does not ask has no tick,
   * so its driven clock has no extra timer, and `/healthz` reports a loop that never lagged). `ioPressure`: the
   * disk's reading for stalls and `/healthz` (absent on macOS or without PSI); `watchdog`: starts the thread that
   * ends a process whose loop has stopped (absent: none).
   */
  readonly loopHealth?: MachineLoopHealth;
  /**
   * A monotonic millisecond clock: the Pacer, the loop meter's lateness and the job charges read it, so a laptop's sleep
   * or a clock step is never work or a stall. Absent: `performance.now`. A suite with a driven clock passes that clock's.
   */
  readonly monoMs?: () => number;
  /** `kernel.selfCounters` (this process's `/proc/self/{io,stat}`). Absent: every read refuses. */
  readonly selfCounters?: SelfCountersPort;
  /** `kernel.helperChannel` (a peer-attested socket for one helper program). Absent: every open refuses. */
  readonly helperChannel?: HelperChannelPort;
  /** `kernel.fileEvents` (the directories the host polls instead of watching). Absent: none is polled. */
  readonly fileEvents?: FileEventsPort;
  /** This user's process table, for `kernel.processes` (kernel-only). Absent: nothing is listed or signalled. */
  readonly processTable?: ProcessTable;
  /** Gzips an opted-in route's answer. Absent: every answer is plain. */
  readonly compressor?: ResponseCompressor;
  /**
   * `kernel.updateHost` per plugin, over the plugin's own declared `report` and `log` state files (their paths inside
   * its state folder). Absent: facts refuse, launches fail.
   */
  readonly updateHost?: (plugin: string, files: UpdateHostFiles) => UpdateHostPort;
  /** Holds a folder open for `RootHandle.pin`. Absent: every pin is refused (`unsupported`). */
  readonly pinner?: SessionRootPinner;
  /** Private scratch folders. Absent: every open is refused. */
  readonly scratch?: ScratchPort;
  /**
   * Takes the home's lifetime lock (`run/daemon.lock`, §9.2): held from just after the nonmutating home decision until
   * stop, so a second daemon on the same home is refused (G57) before it writes anything or removes the socket.
   * Throws {@link StateHomeLockedError} when another daemon holds it.
   */
  readonly homeLock: (home: string) => Promise<HomeLockLease>;
  readonly publicWeb?: import('../contract/ports/public-web.ts').PublicWebPort;
}

export interface Listening {
  readonly addresses: readonly string[];
  /** The TCP host and port it bound, for plugins that hand the address out (`kernel.bind`). */
  readonly bound?: BoundAddress;
  stop(): Promise<void>;
}

export interface HostOptions {
  readonly home: string;
  readonly version: string;
  /** Names this run in every conditional tag; default: a fresh id per boot ({@link bootBuild}). */
  readonly build?: string;
  /** The stamp `GET /v1/health` says (`BUILD_TIME`, the compiled define, unless a suite stands in another build). */
  readonly buildTime?: number;
  // biome-ignore lint/suspicious/noExplicitAny: the generated registry is `DaemonImplementation<any>[]` (each half typed by its own manifest).
  readonly implementations: readonly DaemonImplementation<any>[];
  readonly adapters: HostAdapters;
  /** `config/plugins.yaml`: on/off per plugin. Core is always on. Default: on. */
  readonly enabled?: (id: string) => boolean;
  /** The generated contract hash per package (§9.6): the effective hash, or with `'member'` the member-surface hash. */
  readonly contractHash?: (id: string, surface?: ContractSurface) => string;
  /** The hash of a plugin's client half as this release compiled it (the generated registry), for the plugins port. */
  readonly clientHash?: (id: string) => string | undefined;
  /** The packages a package consumes (the generated registry), for the bridges the plugins port describes. */
  readonly clientConsumes?: (id: string) => readonly string[] | undefined;
  readonly instructionText?: (plugin: string, path: string) => string | undefined;
  /** The local listener (Unix socket + loopback port); started at step 7. */
  readonly listen?: (host: RunningHost) => Promise<Listening>;
  /** The session layer's crypto (WebCrypto unless a suite drives it). */
  readonly sessionCrypto?: SessionCrypto;
  readonly pid?: number;
  /** `<home>-worktrees` unless given. */
  readonly worktrees?: string;
  /** Claude Code's scratch base; `/tmp/claude-<uid>` on Linux unless given, none elsewhere (`scratch` root refuses every call). */
  readonly claudeScratch?: string;
  /** `FYD_TEST_TIMINGS` as `fyd` parsed it (R247); absent is the shipped numbers exactly. */
  readonly timings?: DaemonTimings;
  /** How long a ferret's held files wait to be asked about as ONE item: quiet time and the longest wait. Absent: 20 s and 2 min. `'off'`: every held edit is its own item, as before lists existed. */
  readonly heldSets?: { readonly quietMs: number; readonly maxWaitMs: number } | 'off';
  readonly relayDirectory?: KernelPorts['relayDirectory']; // absent: FY_RELAY_DIRECTORY_ORIGIN, read once at boot
  /** `FYD_BACKGROUND_DELAY_SECONDS` as `fyd` parsed it: when the `worker` job lane opens after start. */
  readonly backgroundDelayMs?: number;
  /** Called once, when the home has been decided and opened for this daemon: from here on the boot log may be written. */
  readonly onHomeOpened?: () => void;
  /** The product's binary names for `kernel.identity`. Default: read from the repo's `bin` keys. */
  readonly binaries?: BinaryNames;
}

export type PluginStatus = 'serving' | 'skeleton' | 'failed' | 'damaged' | 'off' | 'refused';

export interface PluginRecord {
  readonly manifest: Manifest;
  status: PluginStatus;
  damage: readonly StateDamage[];
  half?: DaemonHalf<Manifest>;
  failure?: string;
  readonly lifecycle: PluginLifecycle;
  state?: PluginStateHandle;
}

export interface DoctorLine {
  readonly plugin: string;
  readonly state: 'ok' | 'warn' | 'fail';
  readonly detail: string;
  /** The manifest `doctor` id that produced it, when a declared check did. */
  readonly check?: string;
  /** What to do about it, when the check said. */
  readonly fix?: string;
  /** The report's row name, when it is not "<plugin>: <check>" (see `DoctorFinding.name`). */
  readonly name?: string;
  readonly requirement?: DoctorFinding['requirement'];
  readonly notApplicable?: true;
}

export interface RunningHost {
  readonly dispatcher: Dispatcher;
  readonly identity: DaemonIdentity;
  readonly snapshot: PostBuildSnapshot;
  readonly trace: readonly string[];
  readonly plugins: ReadonlyMap<string, PluginRecord>;
  readonly hooks: HookEngine;
  readonly events: EventBus;
  readonly jobs: JobRunner;
  /** Who offers which retention kind; the retention runner (CORE-20) reads it. */
  readonly retention: RetentionRegistry;
  readonly ids: MintedIdRegistry;
  readonly sessionLayer: SessionLayerHost;
  dispatch(request: ApiRequest): Promise<ApiResponse>;
  callTool(plugin: string, name: string, input: unknown, request: ApiRequest): Promise<ToolResult>;
  doctor(): Promise<readonly DoctorLine[]>;
  stop(): Promise<void>;
}

export type BootOutcome =
  | { readonly kind: 'running'; readonly host: RunningHost }
  | {
      readonly kind: 'refused';
      readonly sentence: string;
      readonly trace: readonly string[];
      /** `'home'` when the folder itself was refused (not ours, or unreadable): nothing else about the boot is wrong. */
      readonly cause?: 'home';
    };

/**
 * The plugin's update seam: the real one only for a plugin that declared `permissions.updateHost` AND the state files
 * `report` and `log` the launch writes to. Their paths are the plugin's declared ones, never a second spelling.
 */
function updateHostOf(manifest: Manifest, adapters: HostAdapters, version: string): UpdateHostPort {
  if (manifest.permissions?.updateHost !== true || adapters.updateHost === undefined)
    return undeclaredUpdateHost(manifest.id, version);
  const declared = (name: string): string | undefined => manifest.data?.state?.find(def => def.name === name)?.path;
  const report = declared('report');
  const log = declared('log');
  if (report === undefined || log === undefined)
    return undeclaredUpdateHost(manifest.id, version, `${manifest.id} did not declare the state files report and log.`);
  return adapters.updateHost(manifest.id, { report, log });
}

const isCore = (id: string): boolean => (CORE_IDS as readonly string[]).includes(id);

/** A need on a skeleton provider: every call throws `503 plugin_unavailable` with the skeleton sentence (D10). */
function unavailablePort(title: string): unknown {
  return new Proxy(
    {},
    {
      get: (_target, property) =>
        property === 'then'
          ? undefined
          : () => {
              throw new ApiError(
                KERNEL_REFUSALS.pluginUnavailable.status,
                `${title} is not built yet in this version of Ferretry.`,
                KERNEL_REFUSALS.pluginUnavailable.code,
              );
            },
    },
  );
}

/** The manifest key under which a plugin provides a token (`provides: { board: BoardPort }` → `board`). */
function provideKey(manifest: Manifest, token: PortToken<unknown>): string | undefined {
  return Object.entries(manifest.provides ?? {}).find(([, candidate]) => candidate.name === token.name)?.[0];
}

function deadlineFrom(clock: Clock): Deadline {
  return ms => {
    let cancel = (): void => {};
    const promise = new Promise<'timeout'>(resolve => {
      cancel = clock.after(milliseconds(ms), () => resolve('timeout'));
    });
    return { promise, cancel: () => cancel() };
  };
}

/**
 * Boots the daemon in the order of §7.6 and records each step in `trace` (the boot-trace test asserts it):
 * home → identity → config → check → state:<id> → build:<id> → bind → snapshot → mount → listen → jobs. The home is
 * decided first because nothing may be read from an undecided folder, and the enabled graph is checked after
 * `config/plugins.yaml` is read, since that file is what says which plugins are on. Nothing is served and no job runs
 * before `bind`; a core piece failing to build stops the boot.
 */
export async function bootHost(options: HostOptions): Promise<BootOutcome> {
  const { adapters, home } = options;
  const trace: string[] = [];
  const phases = createBootPhases(() => adapters.clock.nowMs(), trace);
  // 2. Home: refuse a home that is not ours before creating anything, but decide for real under the lifetime lock —
  // this reading is stale the moment another daemon sets up the same home (today's `storage-factory.ts` order).
  phases.mark('home');
  const preliminary = decideHome(home, await probeHome(adapters.fs, home));
  if (preliminary.kind === 'refuse') return { kind: 'refused', sentence: preliminary.sentence, trace, cause: 'home' };
  if (preliminary.kind === 'create') await adapters.fs.mkdirp(home, 0o700);
  phases.mark('lock');
  let lease: HomeLockLease;
  try {
    lease = await adapters.homeLock(home);
  } catch (error) {
    if (error instanceof StateHomeLockedError) return { kind: 'refused', sentence: error.message, trace };
    throw error;
  }
  // Held until stop; released on every boot that does not end running.
  const cleanup: (() => void | Promise<void>)[] = [];
  let running = false;
  try {
    const outcome = await bootLocked(options, trace, phases, lease, release => cleanup.push(release));
    running = outcome.kind === 'running';
    return outcome;
  } finally {
    if (!running) {
      for (const release of cleanup.reverse()) {
        try {
          await release();
        } catch {
          /* one failed release must not retain the remaining resources */
        }
      }
      await lease.release();
    }
  }
}

async function bootLocked(
  options: HostOptions,
  trace: string[],
  phases: BootPhases,
  lease: HomeLockLease,
  own: (release: () => void | Promise<void>) => void,
): Promise<BootOutcome> {
  const { home } = options;
  // What the kernel sees (routes, children, host file calls) reaches whoever listens, by name and duration only.
  const work = new WorkFeed();
  const adapters = {
    ...options.adapters,
    fs: tapFs(options.adapters.fs, work),
    spawn: tapSpawn(options.adapters.spawn, work),
  };
  const log = scopedLog(adapters.logSink, 'kernel');
  const clock = adapters.clock;
  const storeWatch = new StoreWatch((sentence, fields) => log.warn(sentence, fields));

  // Home and fence, identity (before anything is read from the home).
  const opened = await openHome(adapters.fs, home, `fyd ${options.version}`, clock.now() as Instant);
  if (opened.kind === 'refused') return { kind: 'refused', sentence: opened.decision.sentence, trace, cause: 'home' };
  if (opened.kind === 'logs-refused') return { kind: 'refused', sentence: opened.sentence, trace };
  // From here the log is written: a folder made or tightened now is the first thing it says.
  options.onHomeOpened?.();
  if (opened.logs !== undefined)
    log.info(
      opened.logs === 'made'
        ? 'logs/ did not exist and was made (0700)'
        : 'logs/ was open to other users and is now 0700',
    );
  if (opened.pluginsFileFailed !== undefined)
    log.warn(
      `config/plugins.yaml could not be written for the new home (${opened.pluginsFileFailed}), so Agenda, Board and Topics start off; turn them on in Settings, General, Plugins`,
    );
  const deadline = deadlineFrom(clock);
  phases.mark('identity');
  const identityOutcome = await loadIdentity(adapters.fs, home);
  if (identityOutcome.kind === 'damaged') return { kind: 'refused', sentence: identityOutcome.sentence, trace };
  const identity = identityOutcome.identity;
  // The name is the owner's `host.yaml` `name` when there is one, read at every use so a rename needs no restart; a
  // missing or broken file leaves the last good one in effect, and none is the host name.
  let hostConfig: ConfigPort | undefined;
  const hostname = adapters.hostname;
  const identityPort = Object.freeze({
    daemonId: identity.daemonId,
    get daemonName(): string {
      return daemonNameOf(readHostName(hostConfig), hostname?.() ?? '');
    },
    binaries: options.binaries ?? PRODUCT_BINARIES,
  });
  /** Set once the local listener has bound; cleared as it stops. Read lazily through `kernel.bind`. */
  let listenerAt: BoundAddress | undefined;
  const websockets = adapters.websocket ?? noWebSockets();
  const sessionSigner = createIdentitySigner(identity);

  const implementations = new Map<string, DaemonImplementation>();
  for (const implementation of options.implementations)
    if (implementation.manifest.id !== 'kernel') implementations.set(implementation.manifest.id, implementation);
  const manifests: Manifest[] = [kernelManifest, ...[...implementations.values()].map(impl => impl.manifest)];
  // The loop's own account of its lateness, ticking from here so a stall DURING boot is on the record too. Stopped with
  // the host, or here when the boot does not end running.
  const knownIds = new Set(manifests.map(manifest => manifest.id));
  const ioPressure = adapters.loopHealth?.ioPressure;
  const watchdog = adapters.loopHealth?.watchdog?.();
  // Background work asks the Pacer before each run (a fifth of the main thread at most); a slice over 100 ms is logged
  // with the job or route that held the loop, or `unattributed` when no timed slice accounts for the late tick.
  // Both read the MONOTONIC clock: a sleeping laptop or a clock step is neither a stall nor work to pay back.
  const monoMs = adapters.monoMs ?? ((): number => performance.now());
  const pacer = createPacer({ nowMs: monoMs });
  let loopTicks: { wake(): void; stop(): void } | undefined;
  const slices = createSliceLog({ nowMs: monoMs, onLong: line => log.warn(line), onBusy: () => loopTicks?.wake() });
  let sliceCoveredTick = false;
  const loop = createLoopMeter({
    nowMs: () => clock.nowMs(),
    monoMs,
    ...(ioPressure === undefined ? {} : { io: () => ioPressure.current() }),
    // The suspects of a stall: the boot step while starting, the jobs still running once serving.
    during: () => (serving ? jobs.running() : [`boot: ${phases.current(knownIds)?.step ?? 'start'}`]),
    // A stall a timed slice already accounts for has its line (`slice=… job=…`): not a second one for the same tick.
    onStall: stall => {
      if (!sliceCoveredTick) log.warn(describeLoopStall(stall));
    },
  });
  loop.observe((lagMs, _atMs, during) => {
    sliceCoveredTick = slices.tick(lagMs, during) === 'covered';
  });
  let serving = false;
  const stopIoPressure = ioPressure?.start();
  const stopStalls = [adapters.loopHealth?.stalls?.cpu?.start(), adapters.loopHealth?.stalls?.memory?.start()];
  // Fast (10 ms) while booting or while a job or a route STARTED within BUSY_AGE_MS is in flight (a parked wait, a long poll or an open stream is not work); 1,000 ms otherwise.
  if (adapters.loopHealth !== undefined)
    loopTicks = startLoopTicks({
      meter: loop,
      every: (interval, fn) => clock.every(interval, fn),
      busy: () => !serving || slices.working(BUSY_AGE_MS),
      // What the watchdog quotes if it has to end the process: the boot step still running, never a path or value.
      onTick: () => watchdog?.beat(serving ? [] : [`boot: ${phases.current(knownIds)?.step ?? 'start'}`]),
    });
  const stopTick = (): void => {
    loop.stopMachine();
    loopTicks?.stop();
  };
  const stopLoopHealth = (): void => {
    stopTick();
    stopIoPressure?.();
    for (const stop of stopStalls) stop?.();
    watchdog?.stop();
  };
  own(stopLoopHealth);
  const unsound = privacyRefusals(manifests);
  if (unsound.length > 0)
    return {
      kind: 'refused',
      sentence: `A plugin's private files are not declared soundly, so the daemon did not start:\n${unsound.join('\n')}`,
      trace,
    };
  /** Every plugin's declared private places, composed once: the one list the fence of EVERY root reads (§7.7). */
  const privateFiles = composePrivateFiles(manifests);
  // Config: every declared file of every known plugin, so a plugin turned on later finds its file checked.
  phases.mark('config');
  // Gate's judge is read live: Admission is bound after build, and an absent or throwing one holds the edit.
  const judgeAdmission: { current?: Admission } = {};
  const startsOff = new Set(manifests.filter(manifest => manifest.startsOff === true).map(manifest => manifest.id));
  const config = adapters.config(
    manifests.flatMap(manifest => (manifest.data?.config ?? []).map(def => ({ plugin: manifest.id, def }))),
    configWriteJudge(() => judgeAdmission.current),
    await configEtagKey(identity),
    startsOff,
    new Map(manifests.map(manifest => [manifest.id, manifest.title])),
  );
  // A start that just made this home wrote its `config/plugins.yaml` itself (Agenda, Board and Topics on): that exact text is the
  // daemon's own, so it is in effect and nothing waits for a yes on the first screen. Any other text, or the same text edited
  // by anybody before this load, has another digest and is held as every unconfirmed edit is.
  if (opened.pluginsFileWritten === true)
    config.acknowledge(HOME_PLUGINS_FILE.replace(/^config\//u, ''), HOME_PLUGINS_TEXT);
  await config.reload();
  // The modeline of every file points an editor at its schema, so the schemas are there once a daemon serves.
  await config.publishSchemas?.().catch((cause: unknown) =>
    // The cause (a path and a system reason, never a secret) is what tells an operator why: a full disk or a read-only folder.
    log.warn('the configuration schemas could not be written', {
      reason: cause instanceof Error ? cause.message : String(cause),
    }),
  );
  const stopWatching = config.startWatching?.();
  if (stopWatching !== undefined) own(stopWatching);
  const pluginsYaml = readPluginsYaml(config.port('kernel'));
  hostConfig = config.port('kernel');
  const configWriter = config.writer?.();

  // 1. Check the enabled graph.
  phases.mark('check');
  const chatSet = new Set(manifests.filter(manifest => manifest.chatSet === true).map(manifest => manifest.id));
  const simpleKeeps = (id: string): boolean => pluginsYaml?.simple !== 'on' || chatSet.has(id);
  const yamlEnabled = (id: string): boolean =>
    isCore(id) || (options.enabled?.(id) ?? pluginsYamlSaysOn(pluginsYaml, id, chatSet.has(id), startsOff.has(id)));
  const planWith = (on: (id: string) => boolean) => {
    const planned = HookEngine.plan(
      manifests.filter(manifest => on(manifest.id)),
      log,
      deadline,
      manifests,
    );
    const hookRefused = new Set(planned.refusals.flatMap(refusal => refusal.plugins));
    const hookEdges = (manifest: Manifest): readonly string[] =>
      (manifest.hooks?.takes ?? []).flatMap(take => {
        const offerer = planned.engine.offererOf(take.hook);
        return offerer === undefined ? [] : [offerer];
      });
    const graph = planGraph(
      manifests.filter(manifest => !hookRefused.has(manifest.id) || isCore(manifest.id)),
      on,
      hookEdges,
    );
    const refusals: GraphRefusal[] = [
      ...graph.refused,
      ...planned.refusals.flatMap(refusal =>
        refusal.plugins
          .filter(plugin => !isCore(plugin))
          .map(plugin => ({ plugin, reason: 'hook' as const, sentence: refusal.sentence })),
      ),
    ];
    // a plugin left without a provider only because the enabled set turned that provider off
    const stranded = graph.refused.filter(
      refusal =>
        (refusal.reason === 'needs-refused' || refusal.reason === 'missing-provider') &&
        !planGraph(manifests, () => true, hookEdges).refused.some(other => other.plugin === refusal.plugin),
    );
    return { planned, graph, refusals, stranded };
  };
  let enabled = yamlEnabled;
  let plan = planWith(enabled);
  const bootNotes: DoctorLine[] = [];
  // Said once here, never per call: a host that cannot hold every folder it reads by descriptor.
  const reachNote = await descriptorReachNote(adapters.fs);
  if (reachNote !== undefined) bootNotes.push(reachNote);
  // Said once here: a home on an overlay whose folder inodes are not persistent (the fence closes that disk; fence-overlay.ts).
  for (const note of await overlayFenceNotes(adapters.fs, home).catch(() => [])) {
    bootNotes.push(note);
    log.warn(note.detail);
  }
  /**
   * The private places that are past their budget now (§7.7). Each one makes every other root on that device refuse
   * everything, so it is never silent: one log line per change, and a standing doctor line until it fits again.
   */
  const pastBudget: { current: readonly PlaceBudget[] } = { current: [] };
  const watchPrivate: TruncationWatcher = budgets => {
    const before = pastBudget.current;
    pastBudget.current = budgets;
    const where = (place: PlaceBudget): string => relative(home, place.path);
    for (const place of budgets)
      if (!before.some(was => was.path === place.path))
        log.warn('a private place holds more than its budget, so every read on its device is refused', {
          place: where(place),
          indexed: place.indexed,
          limit: place.limit,
        });
    for (const place of before)
      if (!budgets.some(now => now.path === place.path))
        log.warn('a private place fits its budget again, so its device is no longer refused', {
          place: where(place),
          limit: place.limit,
        });
  };
  // §2.4: a hand-edited plugins.yaml that strands a plugin is refused; boot keeps the last accepted set. A caller
  // that names the enabled set itself (a suite) is not second-guessed.
  if (options.enabled === undefined) {
    const accepted = await readAcceptedPlugins(adapters.fs, home);
    if (plan.stranded.length === 0)
      await writeAcceptedPlugins(
        adapters.fs,
        home,
        plan.graph.order.map(manifest => manifest.id),
        accepted,
      ).catch(() => log.warn('the accepted plugin set could not be written'));
    else if (accepted !== undefined) {
      // The last accepted set may predate the `work` switch, so it can never turn a work plugin on by itself: with
      // `work` not on, Board and Agenda stay off here too. A work plugin's OWN `off` line is recovered like any other.
      // Nor does it turn on a plugin that starts off: only the owner's line does.
      const workOn = pluginsYaml?.work === 'on';
      const mayRecover = (id: string): boolean =>
        (workOn || !WORK_PLUGINS.includes(id)) && (!startsOff.has(id) || yamlEnabled(id));
      const fallback = (id: string): boolean => isCore(id) || (accepted.has(id) && mayRecover(id) && simpleKeeps(id));
      const kept = planWith(fallback);
      if (kept.stranded.length === 0) {
        const turnedOff = manifests.filter(
          manifest => !isCore(manifest.id) && fallback(manifest.id) && !yamlEnabled(manifest.id),
        );
        for (const manifest of turnedOff) {
          const line = await pluginsYamlLine(adapters.fs, home, manifest.id);
          bootNotes.push({
            plugin: 'kernel',
            state: 'warn',
            detail: `config/plugins.yaml${line === undefined ? '' : ` line ${String(line)}`} turns ${manifest.title} off, which ${plan.stranded.map(refusal => manifests.find(item => item.id === refusal.plugin)?.title ?? refusal.plugin).join(', ')} needs, so the daemon started with the last enabled set it accepted.`,
            fix: `Turn ${manifest.title} back on, or turn off what needs it too (fy plugin off ${manifest.id} --with-dependents).`,
          });
        }
        enabled = fallback;
        plan = kept;
      }
    }
  }
  const { planned, graph, refusals } = plan;
  const coreRefusal = [
    ...refusals,
    ...planned.refusals.map(r => ({ plugin: r.plugins[0] ?? '', sentence: r.sentence })),
  ].find(refusal => isCore(refusal.plugin));
  if (coreRefusal !== undefined) return { kind: 'refused', sentence: coreRefusal.sentence, trace };
  // The engine is re-planned over the started set, so a refused plugin's takes do not exist.
  const order = graph.order;
  // Every installed manifest is declared, so a provider turned off or refused is named, unavailable, never absent.
  const { engine: hooks } = HookEngine.plan(order, log, deadline, manifests);

  const data = await loadDataPlugins(adapters.fs, home, new Set(manifests.map(manifest => manifest.id)));
  // What an item names: the installed data plugins' (read once, an install is pinned) united with the owner's config
  // collection of each kind (`config/mcp/<name>.yaml`), read live at every check (no cache: nothing to go stale).
  const items = itemReach({
    installed: await installedItemReach(adapters.fs, home, data.accepted as readonly InstalledItems[]),
    configOwned: configOwnedKinds(order, id => config.port(id)),
  });

  const records = new Map<string, PluginRecord>();
  for (const manifest of manifests) {
    const refusal = refusals.find(candidate => candidate.plugin === manifest.id);
    records.set(manifest.id, {
      manifest,
      status: refusal === undefined ? 'skeleton' : refusal.reason === 'off' ? 'off' : 'refused',
      damage: [],
      lifecycle: new PluginLifecycle(),
      ...(refusal === undefined ? {} : { failure: refusal.sentence }),
    });
  }

  let servingChanged = (): void => undefined;
  const unwatchState: (() => void)[] = [];

  // 3. Open state: every declared file's format.
  /**
   * The state port's pin on the private places (§7.7): a created or replaced private file is pinned by identity, in the
   * very index every root reads, before the write returns. A look that cannot be made rejects the write (the file is on
   * disk, but every root refuses until a look succeeds) and the daemon says so once.
   */
  let toldUnpinned = false;
  openPrivateSaves(adapters.fs, (sentence, limited) => (limited ? log.error(sentence) : log.warn(sentence)));
  const pinReport: PinReport = {
    failed: refusal => {
      if (toldUnpinned) return;
      toldUnpinned = true;
      log.warn(refusal.message);
    },
    // A private write's look that succeeds ends the outage: a second one is said again. The index's own looks do not
    // re-arm it (`looked` is asked only by a create's pin).
    looked: () => {
      toldUnpinned = false;
    },
  };
  const privatePin: PrivatePin = {
    holds: relativeToState => touchesPrivate(privateFiles, relativeToState),
    created: relativeToState =>
      pinCreated(adapters.fs, home, privateFiles, relativeToState, PRIVATE_RECHECK_MS, watchPrivate, pinReport),
  };
  for (const manifest of order) {
    const record = records.get(manifest.id) as PluginRecord;
    if (manifest.id === 'kernel') continue;
    phases.mark(`state:${manifest.id}`);
    const state = adapters.state(manifest, privatePin, pacedUpgrade(pacer, clock, monoMs));
    record.state = state;
    own(() => state.close());
    record.damage = await state.open();
    const cancel = state.onDamageChanged?.(damage => {
      record.damage = damage;
      servingChanged();
    });
    if (cancel !== undefined) {
      unwatchState.push(cancel);
      own(cancel);
    }
  }

  // Shared kernel machinery. `kernel.config-changed` is the app's (`GET /v1/bus`): no plugin subscribes to it in-process,
  // because it names every plugin's files; a plugin hears its own through `ConfigPort.watchState`.
  const events = new EventBus(log, new Set([ConfigChanged.name]));
  const stopConfigFeed = config.onStateChange?.((plugin, move) => {
    try {
      events.publish(ConfigChanged, configChangedPayload(plugin, move));
    } catch {
      // A path the event's bounds do not carry is a wake-up nobody gets; the file's own state is still read by status.
      log.warn('a config change was not published on the bus', { plugin });
    }
  });
  if (stopConfigFeed !== undefined) own(stopConfigFeed);
  // The owner is asked about every held edit (a Request per edit) once Asks is serving; with Asks off nothing is raised.
  const held = heldRequests({
    held: () => configWriter?.held() ?? [],
    onStateChange: listener => config.onStateChange?.(listener) ?? (() => undefined),
    asks: () => boundValue(HeldRequestAsksPort),
    callsignOf: ferret => boundValue(AgentControlPort)?.callsignOf?.(ferret as FerretId),
    after: (ms, fn) => clock.after(milliseconds(ms), fn),
    // What one ferret made is ONE item and ONE touch; who made which file survives a restart.
    ...(options.heldSets === 'off'
      ? {}
      : {
          sets: {
            quietMs: options.heldSets?.quietMs ?? SET_QUIET_MS,
            maxWaitMs: options.heldSets?.maxWaitMs ?? SET_MAX_WAIT_MS,
            now: () => clock.nowMs(),
          },
        }),
    ...(config.heldMakers === undefined ? {} : { makers: config.heldMakers() }),
    log,
  });
  // What a ferret asks for (a plugin, a setting) waits beside the files, for a person's yes on the request.
  const switching = {
    manifests: () => manifests,
    running: (id: string) => inventory().find(entry => entry.id === id)?.on,
  };
  const asksOfFerrets = ferretAsks({
    ...switching,
    writer: () => configWriter,
    admission: () => bound.admission,
    home,
    binary: options.binaries?.client ?? PRODUCT_BINARIES.client,
    held,
    store: config.ferretAsks?.() ?? memoryFerretAsks(),
    undoStore: config.ferretUndo?.() ?? memoryFerretUndo(),
    asks: () => boundValue(HeldRequestAsksPort),
    ferrets: () => boundValue(AgentControlPort),
    memoryBytes: async () => await hooks.contributions(MemoryBudgets)[0]?.item.bytes(),
    nowMs: () => clock.nowMs(),
    after: (ms, fn) => clock.after(milliseconds(ms), fn),
    changed: open => events.publish(FerretAsksChanged, { open }),
    onFile: listener => config.onStateChange?.((_plugin, move) => listener(move.path)) ?? (() => undefined),
    log,
  });
  // A call Ferretry refused a ferret can be asked of the owner: Allow sends that very call through the same table, as the person who pressed.
  const wayPast = bypass({
    asks: () => boundValue(HeldRequestAsksPort),
    ferrets: () => boundValue(AgentControlPort),
    dispatch: async (request, yes) => await dispatcher.dispatch(request, undefined, yes),
    binary: options.binaries?.client ?? PRODUCT_BINARIES.client,
    random: adapters.random,
    after: (ms, fn) => clock.after(milliseconds(ms), fn),
    log,
  });
  // A renamed machine: every open app re-reads the inventory, which carries the name.
  own(config.port('kernel').watch(HostConfigFile, () => events.publish(PluginsChanged, { generation: 1 })));
  const jobs = new JobRunner(clock, log, plugin => records.get(plugin)?.status === 'serving', {
    ...(options.backgroundDelayMs === undefined ? {} : { backgroundDelayMs: options.backgroundDelayMs }),
    pacer,
    slices,
    monoMs,
    // The loop meter only ticks on a host that asked for loop health; without it a run is charged its whole time.
    ...(adapters.loopHealth === undefined ? {} : { busyMs: () => loop.blockedMs() }),
  });
  own(() => jobs.stop());
  const retention = new RetentionRegistry();
  const ids = new MintedIdRegistry(adapters.random);
  const bound: {
    admission?: Admission;
    outputGuard?: OutputGuard;
    holds?: InputHolds;
    redaction?: Redaction;
    workFolders?: WorkFolders;
    agentControl?: AgentControlReader;
    childEnvironments?: ChildEnvironmentOpener;
    secretResolver?: SecretResolver;
  } = {};
  const act = createActRunner(() => bound.holds, ids);
  const redaction: Redaction = {
    read: async fn => {
      if (bound.redaction === undefined)
        throw new ApiError(503, 'Masking is unavailable, so nothing is shown.', 'redaction_unavailable');
      return await bound.redaction.read(fn);
    },
    saved: savedView(() => bound.redaction),
  };
  let frozen: PostBuildSnapshot | undefined;
  let phase: 'building' | 'bound' | 'started' = 'building';
  const bootContexts = new Map<string, DaemonContext<Manifest>>();
  const providerHalf = (token: PortToken<unknown>): { record: PluginRecord; key: string } | undefined => {
    const provider = graph.providers.get(token.name);
    const record = provider === undefined ? undefined : records.get(provider);
    const key = record === undefined ? undefined : provideKey(record.manifest, token);
    return record === undefined || key === undefined ? undefined : { record, key };
  };
  // A per-needer provides entry is built once for each plugin it is bound for (§3.7), with that plugin's id and
  // effective permissions; a shared value is handed to every needer as it is.
  const perNeeder = new ProvidedPerNeeder();
  const liveProvided = (record: PluginRecord, key: string, needer: Needer): unknown =>
    livePort(
      perNeeder.valueFor(
        record.manifest.id,
        key,
        (record.half?.provides as Record<string, unknown> | undefined)?.[key],
        needer,
      ),
      () => {
        if (record.status !== 'serving')
          throw new ApiError(503, `${record.manifest.title} is not running.`, 'plugin_unavailable');
      },
    );
  const pins = new PinRegistry(() => adapters.pinner ?? NO_PINNER);
  /** Paths before gating; whichFor's readers come only from declared manifests, never caller input. */
  const ownerPathsFor = (plugin: string): PathsPort => {
    const readers = handleReaders(plugin, manifests);
    const probe: ExecutableProbe = adapters.executable ?? (async () => false);
    return Object.freeze({
      ...ownerPaths,
      bindProgram: async (path: string, options?: Parameters<PathsPort['bindProgram']>[1]) =>
        await bindProgram(adapters.fs, path, { executable: process.execPath, ...identityPort.binaries }, options),
      locate: async (
        name: string,
        locateOptions: { readonly override: string; readonly directories?: readonly string[] },
      ) =>
        await locateCommand(name, locateOptions, {
          // Asked only for the one variable `gatedOverrides` let through.
          variable: variable => adapters.operatorVariable?.(variable),
          path: adapters.searchPath?.(),
          probe,
        }),
      whichFor: async (name: string, env: ChildEnvironment) => {
        let searchPath: string | undefined;
        try {
          searchPath = bound.childEnvironments?.searchPathOf(env, readers);
        } catch {
          searchPath = undefined;
        }
        return await whichForCommand(name, searchPath, probe);
      },
    });
  };
  const ownerPaths: Pick<PathsPort, 'home' | 'checkDirectory' | 'bindDirectory' | 'stateHomeHolding' | 'which'> =
    Object.freeze({
      home: () => adapters.ownerHome?.() ?? process.env.HOME ?? '/',
      checkDirectory: async (absolutePath: string) => await checkDirectory(adapters.fs, absolutePath),
      bindDirectory: async (absolutePath: string) =>
        await bindDirectory(
          adapters.fs,
          home,
          { files: privateFiles, recheckMs: PRIVATE_RECHECK_MS, watch: watchPrivate },
          absolutePath,
        ),
      // The fence is rebuilt on every ask, from the same home and private places every owner root is judged against.
      stateHomeHolding: async (absolutePath: string) =>
        await stateHomeHolding(
          adapters.fs,
          home,
          { files: privateFiles, recheckMs: PRIVATE_RECHECK_MS, watch: watchPrivate },
          absolutePath,
        ),
      // No probe wired (a test host that gave none): nothing is found, never a guess.
      which: async (name: string, whichOptions?: { readonly directories?: readonly string[] }) =>
        adapters.executable === undefined
          ? undefined
          : await whichCommand(
              name,
              { path: adapters.searchPath?.(), directories: whichOptions?.directories ?? [] },
              adapters.executable,
            ),
    });
  /** The host's own program rows (`doctor-programs.ts`): a lookup on this daemon's `PATH`, nothing launched. */
  const programLines = async (): Promise<readonly DoctorLine[]> =>
    // No probe wired (a test host that gave none): nothing could be looked up, so no row says anything.
    adapters.executable === undefined
      ? []
      : await hostProgramLines({
          which: async name => await ownerPaths.which(name),
          platform: process.platform,
          binary: options.binaries?.client ?? PRODUCT_BINARIES.client,
        });
  /** A plugin's own `resolvers` section, read at each call (unset during build: nothing resolves yet). */
  const resolversOf =
    (id: string): ResolverOf =>
    name =>
      (
        records.get(id)?.half?.resolvers as Readonly<Record<string, (() => readonly string[]) | undefined>> | undefined
      )?.[name];
  // Claude Code's per-user scratch base. Linux only: the open-file proof the cleanup needs reads /proc.
  const scratchBase =
    options.claudeScratch ??
    (process.platform === 'linux' && process.getuid ? `/tmp/claude-${process.getuid()}` : undefined);
  const scratchLayout = scratchBase === undefined ? {} : { scratch: scratchBase };
  // Only a plugin of the accepted graph can own the Tail host, and only while it is serving: one that is off, refused or left out by
  // Simple mode owns nothing, and ambiguity (two owners) still starts nothing.
  const hosted = hostedAtBoot(
    adapters.hosted,
    order,
    home,
    clock,
    log,
    redaction,
    plugin => records.get(plugin)?.status === 'serving',
    {
      ownerHome: ownerPaths.home(),
      worktrees: options.worktrees ?? `${home}-worktrees`,
      ...scratchLayout,
      privateFiles: [...privateFiles],
    },
  );
  const portsFor = (manifest: Manifest, lifecycle: PluginLifecycle): KernelPorts => {
    const rootsPort = rootsPortFor(
      adapters.fs,
      { home, plugin: manifest.id, worktrees: options.worktrees ?? `${home}-worktrees`, ...scratchLayout },
      manifest.permissions?.roots ?? [],
      () => bound.workFolders,
      {
        random: adapters.random,
        privateFiles,
        privateRecheckMs: PRIVATE_RECHECK_MS,
        privateWatch: watchPrivate,
        privateReport: pinReport,
        ...(pins === undefined ? {} : { pins }),
        pinWrite: root => mayWritePin(manifest, root, bound.admission),
        ...(manifest.permissions?.harnessFiles === undefined
          ? {}
          : { harnessFiles: manifest.permissions.harnessFiles }),
        // Only declared own opaque state trees are shared (`kernel.roots.share`), and revoked on stop.
        shareTrees: manifest.permissions?.shareTrees === true,
        // Only the credentials root's owner shares listed basenames; every shared credential is revoked on stop.
        ...(manifest.permissions?.shareCredentials === undefined
          ? {}
          : { shareCredentials: manifest.permissions.shareCredentials }),
        // The person's own Codex home for a host sign-in: `CODEX_HOME` (absolute) else `~/.codex`, named here and nowhere else.
        ownerHome: ownerPaths.home,
        hostCodexHome: () => hostCodexHomeOf(process.env.CODEX_HOME, ownerPaths.home()),
        hostAntigravityHome: () => join(ownerPaths.home(), '.gemini', 'antigravity-cli'),
        // The history-pool door (`RootHandle.linkHistory`): only a manifest that declares it links, and only to its own pool.
        ...(manifest.permissions?.historyPool === undefined ? {} : { historyPool: manifest.permissions.historyPool }),
        setMode: manifest.permissions?.setMode === true,
        ...(manifest.permissions?.projectFiles === undefined
          ? {}
          : { projectFiles: manifest.permissions.projectFiles }),
        stateFiles: manifest.data?.state ?? [],
        onStop: fn => lifecycle.onStop(fn),
      },
    );
    const declaredNetwork = effectivePermissions(manifest.id, manifest.permissions?.network ?? []);
    const fetchPort = restrictFetch(manifest.id, declaredNetwork, adapters.fetch, items, resolversOf(manifest.id));
    return {
      clock,
      log: scopedLog(adapters.logSink, manifest.id),
      hosted: hosted.registry.portFor(manifest.id as PluginId, manifest.tail?.joins),
      state: records.get(manifest.id)?.state?.port as StatePort,
      config: claimedOwnSaves(config.port(manifest.id), held),
      roots: rootsPort,
      events: events.portFor(manifest.id, manifest.data?.publishes ?? []),
      jobs: jobs.portFor(manifest.id),
      retention: retention.portFor(
        manifest.id,
        fn => lifecycle.onStop(fn),
        caller => receipts.unsettled(caller),
        switchDeletingOff(configWriter),
      ),
      workers: workersFor(
        storeWatch.portFor(manifest.id, adapters.workers),
        () => {
          const port = records.get(manifest.id)?.state?.port as HostStatePort | undefined;
          return port === undefined ? undefined : (def, name) => port.sqliteGrant(def, name);
        },
        {
          plugin: manifest.id,
          roots: rootsPort,
          fetch: fetchPort,
          declaresNetwork: declaredNetwork.length > 0,
          mayReach: (hostname, host) => hostPermitted(declaredNetwork, items, hostname, resolversOf(manifest.id), host),
          nowMs: () => clock.nowMs(),
          flooded: plugin => log.warn('a worker flooded its grant channel, so the channel was closed', { plugin }),
        },
        { onStop: fn => lifecycle.onStop(fn), stopping: () => lifecycle.stopping() },
        // GAP(kernel): this wiring itself is untested. Compiled-ness is this process's own module URL, so no unit test
        // runs it compiled, and `fyd --check` in the release smoke starts only DECLARED workers: it proves no false
        // refusal, and stays green if this line is deleted. `workersFor`'s rule is unit-tested (declared-workers.test.ts).
        { urls: () => implementations.get(manifest.id)?.workers },
      ),
      spawn: allowSlices(
        manifest.id,
        manifest.permissions?.slices,
        allowDetachedSpawn(
          manifest.id,
          manifest.permissions?.detached,
          effectivePermissions(manifest.id, manifest.permissions?.spawn ?? []),
          restrictSpawn(
            manifest.id,
            effectivePermissions(manifest.id, manifest.permissions?.spawn ?? []),
            openChildEnvironments(adapters.spawn, () => bound.childEnvironments),
            items,
            pins,
            resolversOf(manifest.id),
            manifest.permissions?.readOnlySpawn,
          ),
          adapters.spawn,
          items,
          // The program's name and pid, never its arguments: a link opener's URL may carry a query.
          (program, pid) => log.info('a detached child was started', { plugin: manifest.id, program, pid }),
          resolversOf(manifest.id),
        ),
      ),
      scratch: adapters.scratch ?? NO_SCRATCH,
      fetch: fetchPort,
      websocket: restrictWebSocket(
        manifest.id,
        effectivePermissions(manifest.id, manifest.permissions?.network ?? []),
        websockets,
        items,
        resolversOf(manifest.id),
      ),
      delegate: delegateFor(manifest, () => dispatcher, bound, log, lifecycle),
      ...listenerPorts({
        manifest,
        dispatcher: () => dispatcher,
        daemonId: identityPort.daemonId,
        onStop: lifecycle.onStop.bind(lifecycle),
        stopping: () => lifecycle.stopping(),
      }),
      bind: { current: () => listenerAt },
      identity: identityPort,
      paths: gatedWhich(
        manifest.id,
        manifest.permissions?.which === true,
        gatedPaths(
          manifest.id,
          manifest.permissions?.checkDirectory === true,
          gatedOverrides(manifest.id, manifest.permissions?.whichOverrides, ownerPathsFor(manifest.id)),
        ),
      ),
      updateHost: updateHostOf(manifest, adapters, options.version),
      hostFacts:
        manifest.permissions?.hostFacts === true
          ? (adapters.hostFacts ?? NO_HOST_FACTS)
          : undeclaredHostFacts(manifest.id, adapters.hostFacts ?? NO_HOST_FACTS),
      selfCounters:
        manifest.permissions?.selfCounters === true
          ? (adapters.selfCounters ?? NO_SELF_COUNTERS)
          : undeclaredSelfCounters(manifest.id, (adapters.selfCounters ?? NO_SELF_COUNTERS).platform),
      helperChannel:
        manifest.permissions?.helperChannel === true
          ? loggedHelperChannel(
              manifest.id,
              adapters.helperChannel ?? NO_HELPER_CHANNEL,
              scopedLog(adapters.logSink, manifest.id),
            )
          : undeclaredHelperChannel(manifest.id),
      fileEvents:
        manifest.permissions?.fileEvents === true
          ? polledOnly(adapters.fileEvents ?? NO_FILE_EVENTS)
          : undeclaredFileEvents(manifest.id),
      // The same rule as the testing host (`./processes.ts`), over this machine's table and this host's own handles.
      processes: processesPortFor(
        manifest.id,
        manifest.permissions?.processes,
        ownFolderSpellings,
        adapters.processTable ?? NO_PROCESS_TABLE,
      ),
      timings: options.timings ?? DEFAULT_DAEMON_TIMINGS,
      relayDirectory: options.relayDirectory ?? relayDirectoryFrom(process.env),
      // Read-only and for every plugin: the same meter `/healthz` reports, never ticked (so 0) unless the root asked.
      loop: loop.port(adapters.loopHealth, work, log),
      // `send` goes through this plugin's OWN guarded fetch, to the exact hosts its manifest names (`./secrets.ts`).
      secrets: ownSecretsPort(
        declaredSecrets(manifest.permissions),
        () => config.secretReferences?.(manifest.id) ?? new Set<string>(),
        () => bound.secretResolver,
        {
          hosts: exactNetworkHosts(declaredNetwork),
          mayReach: (hostname, host) => hostPermitted(declaredNetwork, items, hostname, resolversOf(manifest.id), host),
          transport: outboundSecretTransport(fetchPort, clock),
          log: scopedLog(adapters.logSink, manifest.id),
          // Gate writes it into the security log (`secrets.used`): the name and host, never the value.
          sent: note => bound.admission?.secretSent?.({ plugin: manifest.id, ...note }),
        },
      ),
      signer: signerFor(manifest.id, sessionSigner),
      ...(manifest.id === 'gate' && configWriter !== undefined ? { configFiles: configWriter } : {}),
      act,
      ids: { mint: prefix => ids.mint(prefix) },
      redaction,
      snapshot: {
        current: () => {
          if (frozen === undefined) throw new TypeError('the post-build snapshot is read after build, not during it');
          return frozen;
        },
      },
      plugins: {
        // The live table AND every route any compiled-in plugin declares, switched off or not: an added plugin must not take
        // the first segment a built-in plugin owns, because turning that plugin on later would put two owners on one name.
        claimedSegments: () =>
          claimedSegmentsOf([...routes, ...manifests.flatMap(entry => entry.actions?.routes ?? [])]),
        inventory: () => manifests.map(entry => inventoryEntry(entry, records.get(entry.id)?.status, options)),
      },
      lifecycle,
      contract: {
        hash: surface => {
          if (surface === 'member' && (manifest.actions?.memberRoutes ?? []).length === 0)
            throw new TypeError(`${manifest.id} declares no member routes, so it has no member-surface hash`);
          return options.contractHash?.(manifest.id, surface) ?? 'unhashed';
        },
      },
      publicWeb: publicWebFor(manifest, adapters.publicWeb),
    };
  };

  // 4. Build in start order.
  const failed = async (id: string, why: string): Promise<void> => {
    const record = records.get(id) as PluginRecord;
    record.status = 'failed';
    record.failure = why;
    hooks.markFailed(id);
    events.unsubscribeAll(id);
    await jobs.discard(id);
    await record.lifecycle.stop(() => log.warn('an onStop handler failed', { plugin: id }));
    for (const dependent of dependentsOf(id, order, graph.providers)) {
      const other = records.get(dependent) as PluginRecord;
      if (other.status === 'serving' || other.status === 'skeleton') {
        other.status = 'failed';
        other.failure = `${other.manifest.title} needs ${record.manifest.title}, which failed.`;
        hooks.markFailed(dependent);
        events.unsubscribeAll(dependent);
        await jobs.discard(dependent);
        await other.lifecycle.stop(() => log.warn('an onStop handler failed', { plugin: dependent }));
      }
    }
  };
  for (const manifest of order) {
    if (manifest.id === 'kernel') {
      (records.get('kernel') as PluginRecord).status = 'serving';
      continue;
    }
    const record = records.get(manifest.id) as PluginRecord;
    if (record.status === 'failed' || (await refusedPermission(manifest, failed))) continue;
    phases.mark(`build:${manifest.id}`);
    const implementation = implementations.get(manifest.id);
    if (implementation === undefined || implementation.skeleton === true || implementation.build === undefined) {
      record.status = 'skeleton';
      hooks.attach(manifest.id, undefined, 'skeleton');
      continue;
    }
    const needs: Record<string, unknown> = {};
    const needer = neederOf(
      manifest,
      () => config.credentialRecordReferences?.(manifest.id) ?? new Set<string>(),
      // What a provider acting for this plugin may reach: the kernel's own network decision for it, resolvers included.
      (hostname, host) =>
        hostPermitted(
          effectivePermissions(manifest.id, manifest.permissions?.network ?? []),
          items,
          hostname,
          resolversOf(manifest.id),
          host,
        ),
    );
    let missing: string | undefined;
    for (const [key, token] of Object.entries(manifest.needs ?? {})) {
      const provider = providerHalf(token);
      if (provider === undefined || !['serving', 'skeleton'].includes(provider.record.status)) {
        missing = provider?.record.manifest.title ?? token.name;
        break;
      }
      try {
        needs[key] =
          provider.record.status === 'skeleton'
            ? unavailablePort(provider.record.manifest.title)
            : liveProvided(provider.record, provider.key, needer);
      } catch {
        // A per-needer factory that throws binds nothing: the need is unmet, as if its provider were not running.
        missing = provider.record.manifest.title;
        break;
      }
    }
    if (missing !== undefined) {
      await failed(manifest.id, `${manifest.title} needs ${missing}, which is not running.`);
      continue;
    }
    // Each declared internal root's base is made (0700) before any of the plugin's code can ask for it (§7.7).
    const roots = await ensureInternalRootBases(
      adapters.fs,
      { home, plugin: manifest.id },
      manifest.permissions?.roots ?? [],
      {
        ...(manifest.permissions?.historyPool === undefined ? {} : { historyPool: manifest.permissions.historyPool }),
        stateFiles: manifest.data?.state ?? [],
        privateFiles,
      },
    );
    const worktreesBase = await ensureWorktreesBase(
      adapters.fs,
      { plugin: manifest.id, worktrees: options.worktrees ?? `${home}-worktrees` },
      manifest.permissions?.roots ?? [],
    );
    for (const refused of worktreesBase === undefined ? roots : [...roots, worktreesBase])
      log.warn('a root base was refused and left as it is', {
        plugin: manifest.id,
        root: refused.name,
        refusal: refused.refusal,
        ...(refused.code === undefined ? {} : { code: refused.code }),
      });
    const uses: Record<string, { current(): unknown; enabled(): boolean }> = {};
    for (const [key, token] of Object.entries(manifest.uses ?? {}))
      uses[key] = {
        enabled: () =>
          manifests.some(
            one => enabled(one.id) && Object.values(one.provides ?? {}).some(port => port.name === token.name),
          ),
        current: () => {
          if (phase === 'building') throw new TypeError(`${manifest.id}: an optional port is unbound during build`);
          const provider = providerHalf(token);
          if (provider === undefined || provider.record.status !== 'serving') return undefined;
          return liveProvided(provider.record, provider.key, needer);
        },
      };
    const ctx = {
      manifest,
      needs,
      uses,
      kernel: portsFor(manifest, record.lifecycle),
      hooks: hooks.invokerFor(manifest.id),
    } as unknown as DaemonContext<Manifest>;
    own(() => record.lifecycle.stop(() => log.warn('an onStop handler failed', { plugin: manifest.id })));
    try {
      const built = implementation.build(ctx);
      if (built === null || typeof built !== 'object' || typeof (built as { then?: unknown }).then === 'function')
        throw new TypeError('build must return the half synchronously');
      record.half = built;
      bootContexts.set(manifest.id, ctx);
      record.status = record.damage.length > 0 ? 'damaged' : 'serving';
      hooks.attach(
        manifest.id,
        built.hooks as Readonly<Record<string, unknown>> | undefined,
        record.status === 'serving' ? 'live' : 'failed',
      );
      if (record.status === 'damaged') jobs.pause(manifest.id);
      for (const event of record.status === 'serving' ? (manifest.data?.subscribes ?? []) : []) {
        const fn = (built.subscribers as Record<string, (payload: unknown) => void> | undefined)?.[event.name];
        if (fn !== undefined) events.subscribe(manifest.id, event, fn);
      }
    } catch (error) {
      const thrown = error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
      // The thrown text may carry a path or a value a parser echoed: it stays in the local log and, for a core package
      // (the daemon does not boot), on the operator's own stderr. The record, and so `GET /v1/doctor`, says only which plugin.
      log.error('a plugin failed to build', { plugin: manifest.id, error: thrown });
      if (isCore(manifest.id))
        return { kind: 'refused', sentence: `${manifest.title} failed to build: ${thrown}`, trace };
      await failed(manifest.id, `${manifest.title} failed to build.`);
    }
  }

  // 5. Bind the kernel-bound ports and optional handles; freeze the snapshot.
  phases.mark('bind');
  const boundValue = <T>(token: PortToken<T>): T | undefined => {
    const provider = providerHalf(token as PortToken<unknown>);
    if (provider === undefined || !isCore(provider.record.manifest.id) || provider.record.status !== 'serving')
      return undefined;
    return liveProvided(provider.record, provider.key, KERNEL_NEEDER) as T | undefined;
  };
  Object.defineProperties(bound, {
    admission: { get: () => boundValue(AdmissionPort) },
    outputGuard: { get: () => boundValue(OutputGuardPort) },
    holds: { get: () => boundValue(InputHoldsPort) },
    redaction: { get: () => boundValue(RedactionPort) },
    workFolders: { get: () => boundValue(WorkFoldersPort) },
    agentControl: { get: () => boundValue(AgentControlPort) },
    childEnvironments: { get: () => boundValue(ChildEnvironmentPort) },
    secretResolver: { get: () => boundValue(SecretResolverPort) },
  });
  // Gate's config judge is read live as well.
  Object.defineProperty(judgeAdmission, 'current', { get: () => boundValue(AdmissionPort) });
  phase = 'bound';
  phases.mark('snapshot');
  const started = order.filter(manifest => {
    const status = records.get(manifest.id)?.status;
    return status === 'serving' || status === 'skeleton' || status === 'damaged';
  });
  // A failed plugin stays mounted so its routes answer `plugin_failed` (§3.4); off and refused ones are not.
  const mountable = order.filter(manifest => records.get(manifest.id)?.status !== 'refused');
  frozen = buildSnapshot(
    started,
    data.accepted as readonly DataPluginManifest[],
    options.instructionText ?? (() => undefined),
  );

  // 6. Mount behind admission, by specificity.
  phases.mark('mount');
  const owners = new Map<string, Owner>();
  const ownerOf = (manifest: Manifest): Owner => {
    const existing = owners.get(manifest.id);
    if (existing !== undefined) return existing;
    const owner: Owner = {
      plugin: manifest.id as PluginId,
      title: manifest.title,
      serving: (): Serving => {
        const record = records.get(manifest.id) as PluginRecord;
        switch (record.status) {
          case 'serving':
            return { kind: 'serving' };
          case 'damaged':
            return { kind: 'damaged', files: record.damage.map(damage => damage.file) };
          case 'skeleton':
            return { kind: 'skeleton' };
          default:
            return { kind: 'failed' };
        }
      },
    };
    owners.set(manifest.id, owner);
    return owner;
  };
  const startedAtMs = clock.nowMs();
  const inventory = (): readonly InventoryEntry[] =>
    manifests.map(manifest => {
      const status = records.get(manifest.id)?.status;
      return {
        id: manifest.id,
        on: status === 'serving' || status === 'skeleton' || status === 'damaged',
        contract: options.contractHash?.(manifest.id) ?? 'unhashed',
      };
    });
  // Every declared route, socket and agent tool, by plugin: what Gate asks a device's grants about (§9.6).
  const surfaces: InventorySurfaces = new Map(
    manifests.map(manifest => [manifest.id, inventorySurfacesOf(manifest)] as const),
  );
  const project = (request: ApiRequest, entries: readonly InventoryEntry[]): readonly InventoryEntry[] | undefined => {
    const admission = bound.admission;
    if (admission === undefined) return undefined;
    try {
      return admission.inventory(request, entries, surfaces);
    } catch {
      return undefined;
    }
  };
  const eventPublishers = new Map<string, string>(
    manifests.flatMap(manifest => (manifest.data?.publishes ?? []).map(event => [event.name, manifest.id] as const)),
  );
  const stateCheck = wireStateCheck(jobs.portFor('kernel'), log.child('state'));
  const retentionRunner = wireRetention(jobs, {
    offers: () => retention.offers(),
    rules: () => config.port('kernel').file(RetentionConfigFile),
    nowMs: () => clock.nowMs(),
    pacer,
    yieldToLoop: async () => await clock.sleep(milliseconds(0)),
    log,
  });
  const kernelSources: KernelHalfSources = {
    retention: { runner: () => retentionRunner },
    version: options.version,
    buildTime: options.buildTime ?? BUILD_TIME,
    daemonName: () => identityPort.daemonName,
    simpleMode: pluginsYaml?.simple === 'on',
    inventory,
    project,
    tools: {
      owners: name =>
        [...tools.keys()]
          .filter(key => key.slice(key.indexOf('/') + 1) === name)
          .map(key => key.slice(0, key.indexOf('/'))),
      call: (plugin, name, input, request) => callTool(plugin, name, input, request),
    },
    bus: {
      subscribe: listener => events.onAny(listener),
      publisher: name => eventPublishers.get(name),
      // What `GET /v1/plugins` shows this caller. No Gate: the core pieces only; a Gate projection that throws (undetermined
      // device, provider error) is no frame at all: a live feed fails closed, where the plugin list falls back to core.
      admits: (request, plugin) => {
        const admission = bound.admission;
        if (admission === undefined) return isCore(plugin);
        try {
          return admission.inventory(request, inventory(), surfaces).some(entry => entry.id === plugin);
        } catch {
          return false;
        }
      },
      // A config change names one file: shown only to a caller `GET /v1/config/file` would let read it.
      frame: (request, name, payload) =>
        name !== ConfigChanged.name || configFrameShown(bound.admission, request, payload, CONFIG_FILE_READ),
    },
    sync: { hooks },
    snapshot: () => frozen as PostBuildSnapshot,
    switching,
    ferretAsks: asksOfFerrets,
    bypass: wayPast,
    config: {
      writer: () => configWriter,
      admission: () => bound.admission,
      home,
      binary: options.binaries?.client ?? PRODUCT_BINARIES.client,
      held,
    },
    agentConfig: {
      writer: () => configWriter,
      control: () => bound.agentControl,
      status: () => config.status?.(),
      held,
      home,
      binary: options.binaries?.client ?? PRODUCT_BINARIES.client,
      now: () => String(clock.now()),
    },
    admitTool: (name, request) => {
      const entry = tools.get(`kernel/${name}`);
      if (entry === undefined)
        return { outcome: 'refused', response: errorResponse(404, `there is no tool ${name}`, 'unknown_tool') };
      return admitCall(
        bindings,
        'tool',
        { ...entry.decl, method: 'POST', path: `/v1/tools/kernel/${name}` },
        request,
        new Map(),
      );
    },
    recordTool: (name, request, admitted, status) => {
      const entry = tools.get(`kernel/${name}`);
      if (entry === undefined || !('record' in entry.decl.audit)) return;
      try {
        bindings.admission()?.recorded?.({
          table: 'tool',
          descriptor: { ...entry.decl, method: 'POST', path: `/v1/tools/kernel/${name}` },
          request,
          params: new Map(),
          // A call admission refused has no standing: the record names nobody (today's anonymous actor).
          ...(admitted === undefined ? {} : { standing: admitted.standing, actor: admitted.actor }),
          ...(request.principal === undefined ? {} : { principal: request.principal }),
          status,
        });
      } catch {
        // The record is Gate's; the answer stands.
      }
    },
    doctor: async () =>
      doctorReport([
        ...bootNotes,
        ...stateCheck.lines(),
        ...hosted.lines(),
        ...pastBudgetLines(home, pastBudget.current),
        ...(await receiptLines()),
        ...(await doctorLines(records, hooks, jobs, data.refused)),
        ...(await programLines()),
      ]),
    liveness: () => {
      const boot = phases.current(knownIds);
      const seconds = (ms: number): number => Math.max(0, Math.round(ms / 1000));
      return {
        status: phase === 'started' ? 'ok' : 'starting',
        uptimeSeconds: seconds(clock.nowMs() - startedAtMs),
        pid: options.pid ?? 0,
        boot: {
          phase: phase === 'started' ? 'ready' : 'starting',
          step: boot?.step ?? 'start',
          stepElapsedSeconds: seconds(boot?.stepElapsedMs ?? 0),
          elapsedSeconds: seconds(boot?.bootElapsedMs ?? 0),
        },
        eventLoop: loop.view(),
      };
    },
  };
  const kernelHandlers = kernelRoutes(kernelSources);
  const kernelBus = kernelSockets(kernelSources);
  const kernelToolHandlers = kernelTools(kernelSources);
  const routes: MountedRoute[] = [];
  const sockets: MountedSocket[] = [];
  const memberRoutes: MountedMemberRoute[] = [];
  const tools = new Map<string, { readonly decl: ToolDecl; readonly owner: Owner; readonly handle?: ToolHandler }>();
  for (const manifest of mountable) {
    const owner = ownerOf(manifest);
    const half = records.get(manifest.id)?.half;
    const handlers =
      manifest.id === 'kernel'
        ? (kernelHandlers as Readonly<Record<string, unknown>>)
        : (half?.routes as Readonly<Record<string, unknown>> | undefined);
    for (const decl of manifest.actions?.routes ?? []) {
      const handle = handlers?.[decl.key] as MountedRoute['handle'];
      routes.push({ ...decl, owner, ...(handle === undefined ? {} : { handle }) });
    }
    for (const decl of manifest.actions?.sockets ?? []) {
      const accept = (
        manifest.id === 'kernel'
          ? (kernelBus as Readonly<Record<string, unknown>>)
          : (half?.sockets as Readonly<Record<string, unknown>> | undefined)
      )?.[decl.key] as MountedSocket['accept'];
      sockets.push({ ...decl, owner, ...(accept === undefined ? {} : { accept }) });
    }
    for (const decl of manifest.actions?.memberRoutes ?? []) {
      const handle = (half?.memberRoutes as Readonly<Record<string, unknown>> | undefined)?.[
        decl.key
      ] as MountedMemberRoute['handle'];
      memberRoutes.push({ ...decl, owner, ...(handle === undefined ? {} : { handle }) });
    }
    for (const decl of manifest.actions?.agentTools ?? []) {
      const handle = (
        manifest.id === 'kernel'
          ? (kernelToolHandlers as Readonly<Record<string, unknown>>)
          : (half?.tools as Readonly<Record<string, unknown>> | undefined)
      )?.[decl.name] as ToolHandler | undefined;
      tools.set(`${manifest.id}/${decl.name}`, { decl, owner, ...(handle === undefined ? {} : { handle }) });
    }
  }
  // A call the daemon refuses is said ONCE a minute per identical line, with its reason: the app's own words for a
  // refused device were "could not be read" and the log was silent, so nobody could say which check had said no.
  const warnings = dedupedWarnings(log, () => clock.nowMs());
  const refusalLog = warnings.child('refusals');
  const sayFailure = onceEach(log.child('dispatch'), 'error', () => clock.nowMs());
  const bindings = {
    admission: () => bound.admission,
    admissionDamage: () =>
      providerHalf(AdmissionPort as PortToken<unknown>)?.record.damage.map(({ file }) => file) ?? [],
    outputGuard: () => bound.outputGuard,
    version: options.version,
    build: bootBuild(options.version, options.build),
    work,
    slices,
    refused: (note: RefusalNote) => {
      const line = describeRefusal(note);
      refusalLog.warn(line.message, line.fields);
    },
    // Explain 500s once/min per method + template + error class, without secrets, counting held lines (no rotation).
    failed: (note: FailureNote) => {
      const line = describeFailure(note);
      sayFailure(failureKey(note), line.message, line.fields);
    },
    ...(adapters.compressor === undefined ? {} : { compressor: adapters.compressor }),
  };
  // The receipts of `via: 'kernel'` idempotent routes (CORE-6d): a worker-db store on its own thread, opened at boot without
  // waiting for it (a call that needs it waits for the open), closed with the host.
  let receiptOpening: Promise<SettlingWorkerDb> | undefined;
  const receiptWorkers = workersFor(storeWatch.portFor('kernel', adapters.workers), () => () => ({
    path: join(home, 'state', 'kernel', ReceiptsFile.path),
    label: RECEIPT_FILE_NAME,
  }));
  const receipts = new ExactlyOnce({
    // ExactlyOnce keeps a successful open and asks again after a failed one, so a repaired file heals without a restart.
    db: () =>
      (receiptOpening = openWorkerDb({ workers: receiptWorkers, url: RECEIPTS_WORKER_URL, def: ReceiptsFile, clock })),
    nowMs: () => clock.nowMs(),
    after: (ms, fn) => clock.after(milliseconds(ms), fn),
    // Said once per cause: every `via: 'kernel'` mutating request is refused (503, no effect) until the file is dealt with.
    troubled: cause => log.warn(cause),
  });
  void receipts.warm();
  /** The receipt store's standing doctor lines: a store that cannot be used or a file grown too big. */
  const receiptLines = (): Promise<readonly DoctorLine[]> => receiptDoctorLines(storeWatch.lines(), receipts);
  const dispatcher = new Dispatcher(
    {
      ...bindings,
      receipts,
      bypass: wayPast,
      turnedBack: turnedBack(() => boundValue(AgentControlPort), options.binaries?.client ?? PRODUCT_BINARIES.client),
    },
    { routes, sockets, memberRoutes },
  );

  const callTool = async (plugin: string, name: string, input: unknown, request: ApiRequest): Promise<ToolResult> => {
    const entry = tools.get(`${plugin}/${name}`);
    if (entry === undefined) return { text: `There is no tool ${name}.`, isError: true };
    const descriptor = { ...entry.decl, method: 'POST', path: `/v1/tools/${plugin}/${name}` };
    const decision = admitCall(bindings, 'tool', descriptor, request, new Map());
    if (decision.outcome === 'refused') return { text: refusalText(decision.response), isError: true };
    const refusal = notServing(entry.owner);
    if (refusal !== undefined || entry.handle === undefined)
      return { text: refusalText(refusal ?? { status: 503, headers: new Map(), body: '{}' }), isError: true };
    if (entry.decl.input !== undefined && !entry.decl.input.safeParse(input).success)
      return { text: `The input for ${name} does not fit.`, isError: true };
    const handle = entry.handle;
    const call = { request, params: new Map(), ...decision.standing } as Parameters<ToolHandler>[0];
    let ran = false;
    let status = 200;
    const result = await guardedToolResult(
      entry.decl.guard === 'secrets',
      bindings.outputGuard(),
      async () => {
        ran = true;
        try {
          const built = await runInCall({ actor: decision.actor, standing: decision.standing }, () =>
            handle(call, input),
          );
          status = built.isError === true ? 500 : 200;
          return built;
        } catch (error) {
          status = error instanceof ApiError ? error.status : 500;
          throw error;
        }
      },
      () => {
        const unavailable = notServing(entry.owner);
        return unavailable === undefined ? undefined : { text: refusalText(unavailable), isError: true };
      },
    );
    // Audited after the handler settled; the record is Gate's and never changes the answer.
    if (ran && 'record' in entry.decl.audit) {
      try {
        bindings.admission()?.recorded?.({
          table: 'tool',
          descriptor,
          request,
          params: call.params,
          standing: decision.standing,
          actor: decision.actor,
          ...(request.principal === undefined ? {} : { principal: request.principal }),
          status,
        });
      } catch {
        // The record is Gate's; the tool's answer stands.
      }
    }
    return result;
  };

  // The session layer: one per daemon; every carrier opens a link per session on it (§4.8).
  const sessionLayer = createSessionLayer({
    crypto: options.sessionCrypto ?? new WebCryptoSessionCrypto(),
    identity,
    modes: mode => liveMode(hooks, mode),
    linkMode: () => liveMode(hooks, 'link'),
    ...hostLinksAtBoot(adapters.hosted, hosted.registry, clock, redaction, boundValue, own),
    dispatch: request => dispatcher.dispatch(request),
    sockets: {
      upgrade: request => dispatcher.upgrade(request),
      reauthorize: request => dispatcher.reauthorize(request),
    },
    clock,
    lease: (options.timings ?? DEFAULT_DAEMON_TIMINGS).lease,
    // Only a valid, unnamed `host.yaml` takes the name a pairing brought; the answer is the name the machine now goes by.
    nameMachine: typed => nameUnnamedMachine(hostConfig, typed, () => identityPort.daemonName),
    log: warnings.child('session'),
  });
  own(() => sessionLayer.close());
  // The bound admission may tell the host its policy moved (`watch`): every open stream is re-asked at once. The
  // subscription follows the provider: a different or stopped one drops it.
  let watched: { readonly admission: Admission; readonly cancel: () => void } | undefined;
  const followAdmission = (): void => {
    const current = boundValue(AdmissionPort);
    if (watched?.admission === current) return;
    watched?.cancel();
    watched = undefined;
    if (current?.watch === undefined) return;
    try {
      const cancel = current.watch(() => dispatcher.reauthorizeStreams());
      watched = { admission: current, cancel };
    } catch {
      // A provider that cannot be watched is still re-asked on every serving change and frame.
    }
  };
  own(() => {
    watched?.cancel();
    watched = undefined;
  });
  let carriersChanged = (): void => undefined;
  // One live transition owns every serving projection. Repair is observed only when a state read has verified
  // the restored file; a narrower finding never enters record.damage. Failed builds remain failed.
  const reconcileServing = (): void => {
    followAdmission();
    let changed = false;
    for (const manifest of order) {
      const record = records.get(manifest.id) as PluginRecord;
      if (record.half === undefined || record.lifecycle.stopping()) continue;
      const missing = Object.values(manifest.needs ?? {}).some(token => {
        const provider = providerHalf(token);
        return provider === undefined || !['serving', 'skeleton'].includes(provider.record.status);
      });
      const next = record.damage.length > 0 ? 'damaged' : missing ? 'failed' : 'serving';
      if (record.status === next) continue;
      record.status = next;
      changed = true;
      events.unsubscribeAll(manifest.id);
      if (next === 'serving') {
        delete record.failure;
        hooks.attach(manifest.id, record.half.hooks as Readonly<Record<string, unknown>> | undefined, 'live');
        for (const event of manifest.data?.subscribes ?? []) {
          const fn = (record.half.subscribers as Record<string, (payload: unknown) => void> | undefined)?.[event.name];
          if (fn !== undefined) events.subscribe(manifest.id, event, fn);
        }
        jobs.resume(manifest.id);
      } else {
        hooks.markFailed(manifest.id);
        jobs.pause(manifest.id);
        if (next === 'failed') record.failure = `${manifest.title} needs a provider which is not running.`;
      }
    }
    if (!changed) return;
    carriersChanged();
    for (const mode of SESSION_MODE_KEYS) if (modeDown(hooks, mode)) sessionLayer.endMode(mode);
    // Admission and other bound security providers may affect every standing, including in-flight proofs.
    if (
      [AdmissionPort, OutputGuardPort, InputHoldsPort, RedactionPort].some(token => {
        const provider = providerHalf(token as PortToken<unknown>);
        return provider !== undefined && provider.record.status !== 'serving';
      })
    )
      sessionLayer.close();
    dispatcher.reauthorizeStreams();
    hosted.reconcile();
  };
  servingChanged = reconcileServing;
  reconcileServing();
  let stopHost = async (): Promise<void> => undefined;
  const running: RunningHost = {
    dispatcher,
    sessionLayer,
    identity,
    snapshot: frozen,
    trace,
    plugins: records,
    hooks,
    events,
    jobs,
    retention,
    ids,
    dispatch: request => dispatcher.dispatch(request),
    callTool,
    doctor: async () => [
      ...bootNotes,
      ...stateCheck.lines(),
      ...hosted.lines(),
      ...pastBudgetLines(home, pastBudget.current),
      ...(await receiptLines()),
      ...(await doctorLines(records, hooks, jobs, data.refused)),
      ...(await programLines()),
    ],
    stop: () => stopHost(),
  };

  await runBeforeListenHooks(bootContexts, records, name => phases.mark(name), clock, log); // overlapped, CORE-70b

  // 7. Listen: the local listener and every carrier.
  phases.mark('listen');
  const listening: Listening[] = [];
  if (options.listen !== undefined) {
    const listener = await options.listen(running);
    listening.push(listener);
    listenerAt = listener.bound;
    own(() => {
      listenerAt = undefined;
      return listener.stop();
    });
  }
  const carriers = new Map<string, AbortController>();
  const stopCarriers = (): void => {
    for (const controller of [...carriers.values()].reverse()) controller.abort();
    carriers.clear();
  };
  own(stopCarriers);
  carriersChanged = (): void => {
    const provided = hooks.providers(Carriers);
    for (const [key, controller] of carriers) {
      if (provided.has(key as 'direct' | 'relay' | 'tunnel' | 'webrtc')) continue;
      controller.abort();
      carriers.delete(key);
      sessionLayer.close();
    }
    for (const [key, carrier] of provided) {
      if (carriers.has(key)) continue;
      const controller = new AbortController();
      carriers.set(key, controller);
      phases.mark(`carrier:${key}`);
      void carrier.start(sessionLayer, controller.signal).catch(() => log.warn('a carrier stopped', { carrier: key }));
    }
  };
  carriersChanged();

  // 8. Start jobs in start order.
  phases.mark('jobs');
  // The members of every collection, which boot did not look at (CORE-70): a page at a time under the Pacer, after listen.
  stateCheck.start(order.map(m => [m.id, records.get(m.id)?.state] as const));
  jobs.start();
  hosted.start();
  phase = 'started';
  own(held.start());
  own(asksOfFerrets.start());
  own(wayPast.start());
  serving = true;
  events.publish(PluginsChanged, { generation: 1 });
  // 9. Stop in reverse.
  let stopping: Promise<void> | undefined;
  stopHost = (): Promise<void> => {
    stopping ??= (async () => {
      try {
        trace.push('stop:listen');
        listenerAt = undefined;
        if (sessionLayer.report().sessions > 0)
          await sessionLayer.close().catch(() => log.warn('session shutdown failed'));
        stopCarriers();
        for (const listener of [...listening].reverse()) await listener.stop().catch(() => undefined);
        for (const cancel of unwatchState) cancel();
        stopWatching?.();
        watched?.cancel();
        watched = undefined;
        // Ended alongside the jobs, not before them: an await here would put the jobs' stop deadline a turn later.
        const endHosted = hosted.stop();
        trace.push('stop:jobs');
        await jobs.stop();
        await endHosted;
        receipts.close();
        // An open still in progress is waited for, so no worker thread outlives the host.
        await receiptOpening?.then(
          db => db.close(),
          () => undefined,
        );
        receiptOpening = undefined;
        for (const manifest of [...order].reverse()) {
          const record = records.get(manifest.id) as PluginRecord;
          trace.push(`stop:${manifest.id}`);
          await record.lifecycle.stop(() => log.warn('an onStop handler failed', { plugin: manifest.id }));
          await record.state?.close().catch(() => undefined);
        }
      } finally {
        // Last, even when a step above threw. The lock is released once the jobs have stopped OR were given up on at
        // the deadline (jobs.ts). A given-up job is not cancelled: its code may still run, and write, during the steps
        // above, while the lock is held. After the release fyd exits within microtask hops (stop-signals.ts), but a
        // file-system call the job had already issued may still land after the lock is released (the writes are
        // atomic renames, so at worst a stray temp file).
        trace.push('stop:lock');
        stopLoopHealth();
        await settlePrivateSaves(adapters.fs);
        await lease.release();
      }
    })();
    return stopping;
  };
  // Where the boot time went: phase names and milliseconds only (see `boot-phases.ts`), before the line that says it is done.
  log.info(phases.line(new Set(manifests.map(manifest => manifest.id))));
  // The first line of every run: a log that stays empty on a healthy boot cannot be told from one nothing writes to.
  log.info('the daemon is serving', { version: options.version });
  return { kind: 'running', host: running };
}

/** `config/plugins.yaml` (§3.6), or undefined when it is missing or broken (its last good version is then in effect). */
function readPluginsYaml(port: ConfigPort): PluginsYaml | undefined {
  try {
    return port.file(PluginsConfig);
  } catch {
    return undefined;
  }
}

/** `config/host.yaml`'s `name`, or undefined when it names none, is missing or broken (its last good version stands). */
function readHostName(port: ConfigPort | undefined): string | undefined {
  try {
    return port?.file(HostConfigFile)?.name;
  } catch {
    return undefined;
  }
}

function refusalText(response: ApiResponse): string {
  try {
    const body = JSON.parse(response.body) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : `Refused (${response.status}).`;
  } catch {
    return `Refused (${response.status}).`;
  }
}

/**
 * One failing line per private place that is past its budget (§7.7): what it stops, and how to lift it. The place is
 * named relative to the home (never a value), with how many places were indexed against how many are allowed.
 */
function pastBudgetLines(home: string, budgets: readonly PlaceBudget[]): readonly DoctorLine[] {
  return budgets.map(place => ({
    plugin: 'kernel',
    state: 'fail',
    detail:
      `The private place ${relative(home, place.path)} holds more than its ${place.limit} places, so it is not indexed whole ` +
      `and every file on its disk is refused (by every root but the one that owns it, and by every owner's root there): ` +
      `agent homes, fleet files, work folders, imports and harness homes read nothing from that disk.`,
    fix:
      `Remove what you no longer need under ${relative(home, place.path)} — for ended ferret sessions delete the ` +
      `environment.json in their session folder (the credential is dead then) — it is lifted at the next look.`,
  }));
}

async function doctorLines(
  records: ReadonlyMap<string, PluginRecord>,
  hooks: HookEngine,
  jobs: JobRunner,
  dataRefused: readonly { readonly folder: string; readonly sentence: string }[],
): Promise<readonly DoctorLine[]> {
  const lines: DoctorLine[] = [];
  for (const [id, record] of records) {
    for (const damage of record.state?.narrowed?.() ?? [])
      lines.push({ plugin: id, state: 'warn', detail: damage.sentence });
    if (record.status === 'failed' || record.status === 'refused')
      lines.push({ plugin: id, state: 'fail', detail: record.failure ?? `${record.manifest.title} is not running.` });
    if (record.status === 'damaged')
      for (const damage of record.damage) lines.push({ plugin: id, state: 'fail', detail: damage.sentence });
  }
  for (const report of jobs.reports())
    if (report.failures > 0)
      lines.push({
        plugin: report.plugin,
        state: 'warn',
        detail: `The job ${report.id} failed ${report.failures} times.`,
      });
  for (const note of hooks.notes) lines.push({ plugin: 'kernel', state: 'warn', detail: note });
  for (const refused of dataRefused) lines.push({ plugin: refused.folder, state: 'fail', detail: refused.sentence });
  // Contributed checks first, in contribution order (G158: reachability leads `fyd --check`), then the declared ones.
  const checks: readonly { readonly id: string; readonly item: DoctorCheck }[] = hooks.contributions(DoctorChecks);
  for (const check of checks) {
    try {
      const finding = await check.item.run();
      lines.push({
        plugin: check.id,
        state: finding.state,
        detail: finding.detail,
        ...(finding.fix === undefined ? {} : { fix: finding.fix }),
        ...(finding.name === undefined ? {} : { name: finding.name }),
        ...(finding.requirement === undefined ? {} : { requirement: finding.requirement }),
        ...(finding.notApplicable === undefined ? {} : { notApplicable: true as const }),
      });
    } catch {
      lines.push({ plugin: check.id, state: 'fail', detail: `The check ${check.item.title} failed to run.` });
    }
  }
  // Each started plugin's declared checks (manifest `doctor`), in start order; a check that throws is a failure that
  // names the check, never the thrown text (which may carry anything).
  for (const [id, record] of records) {
    if (record.status !== 'serving' && record.status !== 'damaged') continue;
    const runs = (record.half?.doctor ?? {}) as Readonly<Record<string, DoctorRun | undefined>>;
    for (const check of record.manifest.doctor ?? []) {
      const run = runs[check];
      if (run === undefined) {
        // Declared and not built yet is a note, never a failure: nothing was found wrong, only nothing was checked.
        lines.push({
          plugin: id,
          check,
          state: 'warn',
          detail: notBuiltSummary(check),
        });
        continue;
      }
      try {
        const finding = await run();
        if (finding === undefined) continue;
        lines.push({
          plugin: id,
          check,
          state: finding.state,
          detail: finding.detail,
          ...(finding.fix === undefined ? {} : { fix: finding.fix }),
          ...(finding.name === undefined ? {} : { name: finding.name }),
          ...(finding.requirement === undefined ? {} : { requirement: finding.requirement }),
          ...(finding.notApplicable === undefined ? {} : { notApplicable: true as const }),
        });
      } catch {
        lines.push({ plugin: id, check, state: 'fail', detail: `The check ${check} failed to run.` });
      }
    }
  }
  return lines;
}
