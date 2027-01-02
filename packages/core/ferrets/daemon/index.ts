import { randomBytes } from 'node:crypto';
import type { BearerDigest } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  decodeParameter,
  type FencedPath,
  type PinnedWorkingDirectory,
} from '@ferretry/kernel/contract';
import { type DaemonContext, type DaemonHalf, implementDaemon, perNeeder } from '@ferretry/kernel/manifest';
import { createStartGate } from './lib/ferrets/start-gate.ts';
import { TypedTexts } from './lib/ferrets/typed-texts.ts';
import { lazyReservations } from './lib/ferrets/reservations.ts';
import { archivedAccess, revivingService } from './lib/registry/archived-access.ts';
import { afterLineageReconcile, retryLineage } from './lib/registry/lineage-retry.ts';
import { BootAnnouncements } from './lib/registry/boot-announcements.ts';
import { loadRoster } from './lib/registry/roster-load.ts';
import { wireTails } from './modules/tails.ts';
import {
  archivedRecordReader,
  archivedSummaryReader,
  ferretReviver,
  readFerretDocuments,
} from './lib/registry/ferret-disk.ts';
import { lineageArchive } from './lib/registry/archive-membership.ts';
import { durableLineage, gatedLineageReads, lazyLineageStore, revivalAnnouncer } from './lib/registry/lineage-store.ts';
import { forkPortFor } from './features/forks.feature.ts';
import { scratchPortFor } from './features/scratch.feature.ts';
import { worktreePortFor } from './features/worktrees.feature.ts';
import { harnessVersionReader } from './lib/ferrets/harness-version.ts';
import { overPortFor } from './features/over-without-done.feature.ts';
import { RelocationFence, relocationPortFor } from './features/relocation-source.feature.ts';
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import {
  hasLocalFolder,
  type FerretId,
  type Runner,
  type RunnerHandle,
  FerretChanged,
  FerretStopping,
  FerretStarted,
  FerretFiles,
  type FerretIngestEvidence,
  type OutdatedReason,
  type FerretLoginTimeline,
  type FerretRecord,
  type FerretState,
  FerretsChanged,
  FerretTokensFile,
  type HarnessKey,
  LimitsConfigFile,
  FerretLaunchBasisFiles,
  FerretLaunchRecordFiles,
  FerretRulesReadFiles,
  LAUNCH_ROOTS_KEY,
  LaunchRoots,
  Logins,
  MachineCredentials,
  type LoginKind,
  LaunchParts,
  OPENING_ATTACHMENTS_KEY,
  OpeningAttachments,
  CONVERSATION_STAGE_KEY,
  ConversationStage,
  Runners,
  RUNTIME_START_KEY,
  START_CHOOSE_KEY,
  StartChoose,
  RuntimeStart,
  SitrepLines,
  StartDecide,
  AgentPinsFile,
  FerretDetailsFile,
  FerretTagsFile,
  FerretLaunchEnvironmentFiles,
  FerretLaunchSecretFiles,
  FerretSummaryFiles,
  FerretWaitFiles,
  TerminalRoots,
} from '../contract/index.ts';
import { typedIn } from './lib/ferrets/typed-in.ts';
import manifest from '../manifest.ts';
import { harnessFrom, harnessKeysFrom } from './lib/harnesses.ts';
import { archivedNameClaims } from './lib/names/session-names.ts';
import { ferretsPort } from './lib/ferrets/port.ts';
import { logFirstTaskRecovery, logOwedFirstTask } from './lib/ferrets/first-task-recovery-log.ts';
import { turnWatchFailureFields } from './modules/turn-watch.ts';
import { outdatedMark } from './lib/fleet-list/outdated-mark.ts';
import { deadlineOn, startDefaultModel, startModelRefusal } from './lib/ferrets/model-refusal.ts';
import { AUTO_NO_CHOOSER, AUTO_NO_PREVIEW } from './lib/ferrets/auto-words.ts';
import { FerretsService, type FerretsPorts } from './lib/ferrets/service.ts';
import { helperDecision, noHelperAdmission } from './lib/ferrets/helper-admission.ts';
import { stopUnconfirmedIn } from './lib/ferrets/restart-guards.ts';
import { type SessionId, tryParseSessionId } from './lib/session-id.ts';
import { DEFAULT_CALLSIGN_POOL, NameAllocator, SystemCallsignIssuer } from './lib/names/index.ts';
import type { NameClaim } from './lib/names/types.ts';
import { LedgerNameClaimStore, stateClaimLedger } from './adapters/names/name-claim-store.ts';
import { StateCallsignCounters } from './adapters/names/state-callsign-counters.ts';
import { ambiguousAgentAddressMessage } from '../contract/agent-address.ts';
import { FerretRegistry } from './lib/registry/registry.ts';

import { ConversationLeaseStateDisk } from './adapters/session/lifecycle/conversation-lease-disk.ts';
import { processIncarnationFor } from './adapters/session/lifecycle/process-incarnation.ts';
import { hostBootId } from './adapters/causes/host-boot-id.ts';
import { stateCauseStore } from './adapters/causes/state-cause-store.ts';
import { createCauseLedger } from './lib/ferrets/causes.ts';
import { ConversationLeaseStore } from '../contract/conversation-lease.ts';
import { ConversationLeases, registryLeaseSessions } from './lib/session/lifecycle/conversation-leases.ts';
import { FerretTokenDirectory, type TokenEntry } from './lib/tokens/tokens.ts';

import { instructionsAnswer } from './lib/agent-control/instructions.ts';
import { LaunchEnvironmentStore, switchesOfRecord } from './lib/agent-control/launch-environment.ts';
import { agentControlReader } from './lib/agent-control/reader.ts';
import { owedAutoResume } from './adapters/session/auto-resume/registry-auto-resume-roster.ts';
import { RegistryWorkFolders } from './lib/work-folders/work-folders.ts';
import { ferretsAgendaContext } from './modules/agenda-context.ts';
import { ferretProjects } from './modules/ferret-projects.ts';
import { ferretSyncObjects, ferretSyncSources } from './modules/sync-source.ts';
import { SessionFilesystem } from './lib/session/filesystem/index.ts';
import { KernelGitRunner } from './adapters/git/runner.ts';
import {
  KernelDiffScratch,
  KernelSessionRootPinner,
  projectFileMember,
  RunnerSessionGit,
  realHomeOf,
} from './adapters/session/filesystem/index.ts';
import { StateAgentPinRepository } from './adapters/agent-pins/index.ts';
import { KeyedSerialExecutor } from './adapters/storage/keyed-serial-executor.ts';
import type { StateHomeLaunchReach } from './lib/route-security/state-home.ts';
import { AgentPinService } from './lib/agent-pins/index.ts';
import { FerretTagService } from './lib/ferret-tags/index.ts';
import { StateFerretTagRepository } from './adapters/ferret-tags/index.ts';
import { DaemonStorage } from './adapters/storage/session-storage.ts';
import { SessionFiles, type SessionFilesDeps } from './modules/session-files.ts';
import { HistoryEventSource } from './modules/fleet-events.ts';
import { folderLister } from './lib/ferrets/folder-listing.ts';
import { callerIsAgent } from './lib/ferrets/launch-origin.ts';
import { SessionConfigSchema, SessionStateSchema } from './lib/protocol/session.ts';
import { displayModel, ingestEvidence } from './lib/protocol/session-subtree.ts';
import { loginTimeline } from './lib/ferrets/launch-evidence.ts';
import { livePaneLimits } from './lib/ferrets/pane-limits.ts';
import { promptOf } from './lib/ferrets/prompt.ts';
import { FileLastSnapshotStore } from './adapters/session/snapshot/file-last-snapshot-store.ts';
import { LastSnapshotCapture } from './lib/session/snapshot/capture.ts';
import { LastSnapshotReading } from './lib/session/snapshot/read.ts';
import { HarnessTranscript } from './adapters/session/live/harness-transcript.ts';
import { loginKeyChanged } from './lib/ferrets/changed-key.ts';
import { outdatedReasons } from './lib/ferrets/launch-basis.ts';
import { LAUNCH_INSTRUCTION_FILES } from './lib/ferrets/launch-record.ts';
import { lifecycleStatus, withLifecycleStatus } from './lib/ferrets/session-document.ts';
import { standingRulesSource } from './lib/ferrets/standing-rules.ts';
import features from './generated/features.ts';
import { callerFerret, NOT_OWN_FERRET_CODE } from './features/caller.ts';
import { registerFeatures } from './features/compose.ts';
import { LaunchStepRegistry } from './lib/ferrets/launch-steps.ts';
import { TURN_WATCH_JOB } from './features/turn-watch.feature.ts';
import type { FerretsContext, LateBindings } from './features/types.ts';

export { callerFerret, NOT_OWN_FERRET_CODE, TURN_WATCH_JOB };

/** A random ferret id: base-36 time + 8 hex characters (today's `TimeSessionIdFactory`). */
const mintId = (nowMs: number): FerretId => `${nowMs.toString(36)}-${randomBytes(4).toString('hex')}` as FerretId;

/**
 * The longest Ferrets holds the daemon's listener back for its records and tokens to load. Under the kernel's own
 * 5 s `beforeListen` bound, so Ferrets (not the kernel) is the one that says it ran out.
 */
const FERRETS_READY_WAIT_MS = 4_000;

/** How many boot announcements go out before the event loop gets a turn (CORE-70b). */
const ANNOUNCE_SLICE = 100;

/** The start reservations' database thread (`workers/reservations.worker.ts`; embedded in the binary by its declaration). */
const RESERVATIONS_WORKER_URL = new URL('./workers/reservations.worker.ts', import.meta.url);
/** The lineage index's database thread (`workers/lineage.worker.ts`; embedded in the binary by its declaration). */
const LINEAGE_WORKER_URL = new URL('./workers/lineage.worker.ts', import.meta.url);
/** The Tail host's reader of a harness's own database (`workers/tail-rows.worker.ts`; the Tail host's own program starts it, this only declares it so the binary embeds it and `fyd --check` probes it). */
const TAIL_ROWS_WORKER_URL = new URL('./workers/tail-rows.worker.ts', import.meta.url);

function build(ctx: DaemonContext<typeof manifest>): DaemonHalf<typeof manifest> {
  const { kernel, hooks, needs } = ctx;
  const log = kernel.log.child('ferrets');
  let generation = 0;
  // I108: announce at the registry mutation, including removal, after the service's durable write. The ones the boot makes while
  // it fills the registry from disk wait for the listener and go out paced (CORE-70b); every later change goes out at once.
  const announcements = new BootAnnouncements<ReturnType<typeof FerretsChanged.schema.parse>>(
    event => kernel.events.publish(FerretsChanged, event),
    ANNOUNCE_SLICE,
  );
  const registry = new FerretRegistry(
    [],
    change => {
      generation += 1;
      if (change.state === 'stopped' || change.gone === true) late.forgetReplyDraft?.(change.ferret);
      fleetSync.changed(change.ferret);
      announcements.push({ ...change, generation });
    },
    summary => relocations.mark(summary),
  );
  // Device Sync's fleet objects, told of every registry change.
  const fleetSync = ferretSyncSources({
    registry,
    isArchived: ferret => isArchived(ferret),
    clock: kernel.clock,
    pinnedAt: () => agentPins.pinnedAt(),
    tags: () => ferretTags.marks(),
    linkMark: summary => late.linkMark?.(summary) ?? summary,
    warn: message => log.warn(message),
  });

  const tokens = new FerretTokenDirectory();
  const relocations = new RelocationFence(kernel.state, () => registry.list().filter(hasLocalFolder));
  const workFolders = new RegistryWorkFolders(registry);
  // The ONE answer to "which runner is this ferret on": the `runner` its record names, never a single global. A ferret on a
  // linked machine names this machine's runner key but runs on that machine's: it has none here, so no sweep probes the wrong socket.
  const runnerOf = (ferret: FerretId): Runner | undefined => {
    const record = registry.get(ferret);
    const key = record?.machine === undefined ? record?.runner : undefined;
    const found = key === undefined ? 'unavailable' : hooks.provider(Runners, key);
    return found === 'unavailable' ? undefined : found;
  };
  const harnessOf = (key: HarnessKey) => harnessFrom(hooks, key);
  const tails = wireTails({
    kernel,
    registry,
    loaded: async () => await ready(),
    harnessOf,
    processIdentityOf: async ferret => await late.processIdentity?.(ferret),
    startReport: message => log.info(message),
  });
  // Sync answers fail closed until records load. A roster missing any record or details file is not whole.
  // `hydrated` answers immediately: never clear a ferret's state on the strength of an incomplete roster.
  let hydrated = false;
  // Whether the lineage index was READ (the boot, or the background retry after one that could not): the archived list is unknown until it was.
  let lineageRead = false;
  let missingRecord = false;
  // The pane each live record named WHEN THE DAEMON FOUND IT ON DISK: the only incarnations the boot re-attach may adopt.
  const persistedPanes = new Map<FerretId, string>();
  // Every ferret THIS daemon has opened a pane for since it booted. A pane id is not an incarnation: tmux hands the same
  // ids out again when its server restarts, so a fresh launch can carry the very handle the record held on disk. Only a
  // launch changes the incarnation, so a ferret in here is never adopted again; its launch already bound its own pane.
  const launchedHere = new Set<FerretId>();
  // The lineage index (CORE-21): one small row for EVERY ferret, archived or not; the registry's authority for who started
  // whom. It is read first, by pages, and the boot then reads only the records of ferrets that are not archived.
  const lineageStore = lazyLineageStore({ workers: kernel.workers, url: LINEAGE_WORKER_URL, clock: kernel.clock });
  const lineageDurable = durableLineage(lineageStore, kernel.clock, log);
  // Set when the daemon stops, so the background read of an index the boot could not read (CORE-79) ends.
  let stopping = false;
  const stopWaits = new AbortController();
  kernel.lifecycle.onStop(async () => {
    stopping = true;
    stopWaits.abort();
    announcements.discard();
    await lineageDurable.flush();
    await lineageStore.stop();
  });
  // Rows older than 7 days of the database's own request log go once a day, chunk by chunk, on the worker lane.
  kernel.jobs.add({
    id: 'lineage-sweep',
    schedule: { every: milliseconds(24 * 60 * 60 * 1000) },
    lane: 'worker',
    run: async () => await lineageStore.sweep().catch(() => undefined),
  });
  // Which sessions are archived is the lineage index's to say: the store asks it and commits an archive through its database.
  const sessionStore = new DaemonStorage(
    kernel.state,
    { now: () => kernel.clock.now() },
    log,
    undefined,
    undefined,
    undefined,
    lineageArchive(registry.lineage, async () => await lineageDurable.flush()),
  );
  const loaded = (async () => {
    // The lineage index is the ONLY record of which ferrets are archived (CORE-20b): it is read first, and the session store,
    // which asks it, then lets go of the index rows of the sessions it says left.
    const roster = await loadRoster({
      state: kernel.state,
      registry,
      store: lineageStore,
      attach: index => index.attach(lineageDurable.sink),
      hold: () => lineageDurable.hold(),
      log,
      sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    });
    // An index the boot could not read is read again in the background, never awaited: until it is, the mirror is held and the
    // archive and purge passes do not run; the first read that succeeds reconciles memory with it once (CORE-79).
    const afterReconciled = afterLineageReconcile({
      dropArchivedRows: () => sessionStore.dropArchivedRows(),
      announce: ferret => hooks.observe(FerretChanged, { ferret, state: 'stopped', change: 'archived' }),
    });
    if (!roster.lineageKnown)
      void retryLineage({
        store: lineageStore,
        registry,
        durable: lineageDurable,
        seen: roster.seen,
        sleep: async (ms, signal) => await kernel.clock.sleep(milliseconds(ms), signal),
        signal: stopWaits.signal,
        stopped: () => stopping,
        afterReconcile: left => {
          lineageRead = true;
          afterReconciled(left);
        },
        log,
      });
    sessionStore.dropArchivedRows();
    if (roster.incomplete) missingRecord = true;
    for (const [ferret, pane] of roster.panes) persistedPanes.set(ferret, pane);
    const held = await kernel.state.read(FerretTokensFile);
    // An unreadable/missing token document beside existing records cannot prove no owner cut-off was held.
    if (!held.ok || (held.value === undefined && registry.list().length > 0)) tokens.unavailable();
    if (held.ok && held.value !== undefined) for (const entry of held.value.tokens) tokens.add(entry as TokenEntry);
    lineageRead ||= roster.lineageKnown;
    hydrated = true;
  })();
  // The boot's announcements, once the daemon is listening: ANNOUNCE_SLICE at a time, a turn for the loop between slices.
  kernel.jobs.add({
    id: 'ferrets.announce-boot',
    schedule: { onceAfterStart: true },
    run: async signal => {
      await announcements.drain(ANNOUNCE_SLICE, async () => await kernel.clock.sleep(milliseconds(0)), signal);
    },
  });
  // A fresh runner has no launch bindings. Restore each persisted pane's registered key so its screen can be read and a
  // send can type. This cannot run while the records load: the Runners provider is built AFTER Ferrets (Terminals needs
  // Ferrets), so it is 'unavailable' there. A job runs once the daemon has started, when every provider is in place.
  // Each adoption takes the ferret's own lifecycle queue (the one start, stop and resume use) and adopts only the pane the
  // daemon found on disk: a stop or resume that replaced it meanwhile (even onto the same recycled pane id) has launched a pane that already holds its binding,
  // and adopting THAT would overwrite the launch chain the runner proved it by.
  kernel.jobs.add({
    id: 'ferrets.reattach-panes',
    schedule: { onceAfterStart: true },
    run: async signal => {
      await ready();
      // The panes that attached: each is given its lost first task (if it lost one) AFTER the whole loop, on its own, so a pane
      // that is not ready (its readiness wait is bounded by the harness, about 27 s, and a parked Codex waits longer) never holds
      // another ferret's re-attach, nor this job.
      const attachedPanes: [FerretId, Runner][] = [];
      for (const [ferret, found] of persistedPanes) {
        const record = registry.get(ferret);
        if (record === undefined) continue;
        const runner = runnerOf(ferret);
        if (runner === undefined) {
          log.warn('a persisted pane could not be attached: no runner is available', { ferret });
          continue;
        }
        await sessionFiles.serial.run(ferret, async () => {
          const current = registry.get(ferret);
          if (current === undefined || current.handle !== found || current.state === 'stopped') return;
          if (launchedHere.has(ferret)) return;
          const attached = await runner.attach(
            found as RunnerHandle,
            current.harness,
            harnessOf(current.harness)?.screenReader,
            ferret,
          );
          if (!attached.ok) {
            log.warn('a persisted pane could not be attached', { ferret, reason: attached.error });
            return;
          }
          attachedPanes.push([ferret, runner]);
        });
      }
      // A daemon that died between the `working` write and the first task leaves a ferret idle at its prompt: finish it once.
      // Each recovery is its own detached run in the ferret's own lifecycle lane; a failure is caught and said, per ferret.
      for (const [ferret, runner] of attachedPanes)
        void sessionFiles.serial
          .run(ferret, async () => await service.recoverFirstTurn(ferret, runner, () => signal.aborted))
          .then(
            recovered => logFirstTaskRecovery(log, ferret, recovered),
            () => logFirstTaskRecovery(log, ferret, 'failed'),
          );
    },
  });
  // Until loading settles, Gate answers a ferret bearer retryable 503; afterwards an unknown digest is a stranger's.
  let settled = false;
  void loaded.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  const ready = async (): Promise<void> => {
    await loaded;
  };
  // The owner's sidebar pins (agent-pins.json): the service marks `pinnedAt` on each summary from them.
  const pinClock = { now: () => kernel.clock.now() };
  const agentPins = new AgentPinService(
    new StateAgentPinRepository(kernel.state, AgentPinsFile),
    pinClock,
    new KeyedSerialExecutor(),
  );

  // The tags of every ferret (tags.json), stamped on each summary beside the pin. A deleted ferret's entry goes at the next change.
  const ferretTags = new FerretTagService(
    new StateFerretTagRepository(kernel.state, FerretTagsFile),
    pinClock,
    new KeyedSerialExecutor(),
    ferret => registry.lineage.get(ferret as FerretId)?.purge === 'done',
  );

  // The journal stream's source: each ferret's history.jsonl, and the append edge below.
  const eventSource = new HistoryEventSource(kernel.state, () => registry.list().map(ferret => ferret.id));

  /** A ferret's `waiting.json`, or an empty one: what it declared, the time credited for it, and when it finished. */
  const parkedFile = async (ferret: FerretId) => {
    const read = await kernel.state.read(FerretWaitFiles, ferret);
    return read.ok && read.value !== undefined ? read.value : {};
  };

  // The session store and the ferret's private session files. Everything a session keeps that is a credential or an
  // irreversible-act record sits on the internal `sessions` root (one minted ferret folder per handle), never on `work`.
  // The archive is known once the index is loaded and the store has let go of its rows: the roster load is that moment.
  const storeLoaded: Promise<unknown> = loaded;
  // A write (or a pin, a card, an agenda item) that brings an archived session back brings its record back into memory.
  // The revival is announced once, AFTER the "no longer archived" row is committed to the lineage database.
  const revive = ferretReviver(
    kernel.state,
    registry,
    revivalAnnouncer({
      flush: async () => await lineageDurable.flush(),
      onCommitted: listener => lineageDurable.onCommitted(listener),
      announce: (ferret, state) => hooks.observe(FerretChanged, { ferret, state, change: 'revived' }),
      log,
    }),
  );
  sessionStore.onRetained(async ids => {
    for (const id of ids) await revive(id as unknown as FerretId);
  });
  const {
    resolve: addressOf,
    refuseUnknown,
    reviveForWrite,
  } = archivedAccess({
    registry,
    archive: { addressed: reference => sessionStore.archivedAddressed(reference) },
    retain: async ferret => await sessionStore.retainSession(ferret as unknown as SessionId),
    revive,
  });
  /**
   * A ferret's history event, without the session index. The storage's own `appendHistory` owns the sequence: it runs in
   * the same session lane as `sessionStore.append`, so a ferret's history and its session journal never share a number.
   */
  const appendHistory = async (ferret: FerretId, type: string, data: Readonly<Record<string, unknown>>) =>
    await sessionStore
      .appendHistory(ferret as unknown as SessionId, type, data)
      .then(event => {
        eventSource.publish({
          sequence: event.sequence,
          sessionId: event.sessionId,
          time: event.time,
          type: event.type,
          data: event.data,
        });
      })
      .catch((error: unknown) =>
        log.warn('a ferret history event could not be recorded', {
          ferret,
          type,
          error: error instanceof Error ? error.message : String(error),
        }),
      );

  // ONE executor for the callsign ledger: what makes a claim atomic across concurrent starts and renames.
  const callsignSerial = new KeyedSerialExecutor();
  // What the fleet holds: its records, and the sessions the archive took out of the live set (they keep their name for the
  // same window, so `fy send <name>` never meets a second session of that name).
  const heldClaims = (): readonly NameClaim[] => [
    ...registry.nameClaims(),
    ...archivedNameClaims(sessionStore.listArchivedSessions()),
  ];
  const claimStore = new LedgerNameClaimStore(stateClaimLedger(kernel.state), callsignSerial, heldClaims);
  // The archived half of what is held is known only once the store's archive is loaded: every allocation and every
  // "what is held" answer waits for it (a load that failed holds no archived name, as a store with no archive).
  const archiveRead = async (): Promise<void> => {
    await storeLoaded.catch(() => undefined);
  };
  const claims = {
    allocate: async (request: Parameters<NameAllocator['allocate']>[0]) => {
      await archiveRead();
      return await new NameAllocator(claimStore, {
        // Rotating the pick so two starts racing for the pool do not both begin at its first entry.
        nextIndex: upperExclusive => Math.floor(Math.random() * upperExclusive),
      }).allocate(request);
    },
    release: async (callsign: string, ownerId: string) => await claimStore.release(callsign, ownerId),
  };
  const systemCallsigns = new SystemCallsignIssuer({
    counters: new StateCallsignCounters(kernel.state),
    // Every callsign the fleet holds or has held, expired claims included, as today's `held`: a stopped ferret's id is
    // never issued again.
    held: async () => {
      await archiveRead();
      return heldClaims().map(claim => claim.callsign);
    },
    serial: callsignSerial,
  });

  const saveTokens = async (entries: readonly TokenEntry[]): Promise<void> =>
    await kernel.state.write(FerretTokensFile, {
      format: 1,
      tokens: entries.map(entry => ({ ...entry })) as never,
    });
  // Owner cut-off waits for held tokens to load (unknown is not "not cut off"); every write persists `tokens.json`.
  // One set of conversation leases for the whole daemon: the lifecycle claims through it before a pane exists, and Ferrets'
  // launch (the ONE place every pane opens) holds the pane's conversation on it and frees it when the ferret stops.
  const conversationLeases = new ConversationLeases(
    new ConversationLeaseStore(
      new ConversationLeaseStateDisk(
        kernel.state,
        processIncarnationFor(kernel.hostFacts, kernel.spawn),
        { nowMs: () => kernel.clock.nowMs(), sleep: async ms => await kernel.clock.sleep(milliseconds(ms)) },
        kernel.hostFacts.platform,
      ),
      () => new Date(kernel.clock.nowMs()),
    ),
    registryLeaseSessions(
      registry,
      async id => await sessionStore.readState(id),
      key => harnessOf(key)?.facts,
    ),
    process.pid,
  );

  // Leases whose writer is long gone are removed in small batches: once after boot, then once a day, on the worker lane.
  // Only a count is logged, never a path or an id.
  const sweepLeases = async (): Promise<void> => {
    await ready();
    await storeLoaded.catch(() => undefined);
    const removed = await conversationLeases.sweep(async ms => await kernel.clock.sleep(milliseconds(ms)));
    if (removed > 0) log.info('stale conversation leases were removed', { removed });
  };
  for (const [id, schedule] of [
    ['ferrets.lease-sweep-boot', { onceAfterStart: true }],
    ['ferrets.lease-sweep', { every: milliseconds(24 * 60 * 60 * 1000) }],
  ] as const)
    kernel.jobs.add({
      id,
      schedule,
      lane: 'worker',
      run: async () =>
        await sweepLeases().catch(() => log.warn('the stale conversation lease sweep failed and will run again later')),
    });

  const sessionFilesDeps = {
    roots: kernel.roots,
    storage: sessionStore,
    clock: { now: () => kernel.clock.now() },
    sleep: async delay => await kernel.clock.sleep(delay),
    modelPickedAt: ferret => late.modelPickedAt?.(ferret),
    // The requested label and parent: lineage uses them only for a ferret with no session document yet.
    fleet: () =>
      registry.list().map(ferret => {
        const label = registry.detailsOf(ferret.id)?.options?.label;
        return {
          id: ferret.id,
          ...(label === undefined ? {} : { label }),
          ...(ferret.parent === undefined ? {} : { parent: ferret.parent }),
        };
      }),
    // What a ferret's session document is made from (ruling #31b): its record and its start options.
    seed: id => {
      const record = registry.get(id as unknown as FerretId);
      return record === undefined ? undefined : { record, details: registry.detailsOf(record.id) };
    },
    log,
    diskFreeBytes: async folder => await kernel.hostFacts.diskFreeBytes(folder),
  } satisfies SessionFilesDeps;
  const sessionFiles = new SessionFiles(sessionFilesDeps);
  // Every held ferret gets its session document once the records and the store's archive are loaded, before any start
  // or resume reads the fleet's lineage (which refuses while an indexed ferret has none). Each stamp waits for it.
  void sessionFiles
    .backfill(async () => {
      await loaded;
      await storeLoaded.catch(() => undefined);
      return registry.list().map(ferret => ferret.id);
    })
    .catch((error: unknown) =>
      log.warn('the ferret session documents could not be checked at boot', {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  // The launch environment: ONE store, written by every launch and read by `instructions` (stored over what the record
  // implies; RULING #30). Each section's flag is its OWNER's launch part: Pack's `FY_PACK`, Agenda's `FY_AGENDA` and
  // Conversation's `conversation-hypermedia` (FY_HYPERMEDIA, only when the owner set the ferret's switch) are registered.
  // Lessons' `FY_LEARNING_PASSIVE` is registered too. With no hypermedia switch set, the launch itself hands the pane
  // (and records) the mode's default (`modeSwitchDefaults`: on for an interactive ferret, off for an auto one).
  // Until each lands its section is not recorded, and `instructions` reads it as off: no stand-in. Each is one line in
  // ports-pending.json under its owner (ferrets).
  const launchEnvironment = new LaunchEnvironmentStore(
    {
      read: async ferret => {
        const read = await kernel.state.read(FerretLaunchEnvironmentFiles, ferret);
        return read.ok ? (read.value ?? {}) : {};
      },
      write: async (ferret, environment) => await kernel.state.write(FerretLaunchEnvironmentFiles, environment, ferret),
    },
    async ferret => switchesOfRecord(registry.get(ferret), registry.detailsOf(ferret)),
  );

  // The state document's LIFECYCLE status follows the registry (U4): made `starting`, it moves to `running` once the
  // launch settles and to `stopped` at a stop, as today's lifecycle moved it (`lifecycleStatus`). The turn watch's writer
  // re-reads that status under the lock, so a document left `starting` would never be given a turn. One lane per
  // ferret, in the order the registry changed; a ferret with no document yet is left alone.
  const statusLane = new KeyedSerialExecutor();
  const followStatus = (ferret: FerretId, state: FerretState, cause: 'lifecycle' | 'reconcile'): void => {
    const id = tryParseSessionId(ferret);
    if (id === undefined) return;
    void statusLane
      .run(ferret, async () => {
        if ((await sessionStore.readState(id).catch(() => undefined)) === undefined) return;
        await sessionStore.updateState(id, raw => {
          const current = SessionStateSchema.safeParse(raw);
          const next = current.success
            ? lifecycleStatus(current.data.status, state, cause, registry.get(ferret)?.cause?.kind === 'login_ended')
            : undefined;
          return next === undefined
            ? raw
            : withLifecycleStatus(raw as Record<string, unknown>, next, kernel.clock.now());
        });
      })
      .catch((error: unknown) =>
        log.warn("a ferret's state document could not follow its lifecycle", {
          ferret,
          ...turnWatchFailureFields(error),
        }),
      );
  };

  // An ended ferret's `environment.json` (its plaintext `fys_` credential, dead now) is deleted: on every edge to
  // `stopped` (a normal end, a failed launch, a kill: each writes that edge) and, at arm, for every ferret already
  // stopped (a crash, or an end this code did not yet delete). Best effort and logged: a failure never fails the end.
  const removeEnvironment = (ferret: FerretId): void => {
    const id = tryParseSessionId(ferret);
    if (id === undefined) return;
    void sessionFiles
      .removeEnvironment(id, () => registry.get(ferret)?.state === 'stopped')
      .catch((error: unknown) =>
        log.warn("an ended ferret's environment file could not be removed", {
          ferret,
          ...turnWatchFailureFields(error),
        }),
      );
  };

  // The ferret's last screen, kept as it stops (F-0326): one `Runner.look` (an act on the pane, masked by the runner),
  // masked again here, written 0600 to its own folder on the sessions root, bounded by the kernel clock.
  const lastSnapshots = new LastSnapshotCapture({
    // read-scoped: none — a factory typed LastSnapshotWriter (write only); the frame it is handed was masked inside Redaction.read in LastSnapshotCapture.captureOnce
    store: id => new FileLastSnapshotStore(sessionFiles.root(id), id),
    redaction: kernel.redaction,
    sleep: async (delay, signal) => await kernel.clock.sleep(delay, signal),
    log,
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
  });
  // The ferret's stored last screen, read back (`FerretsApi.lastSnapshot`): masked AGAIN on every read.
  const lastSnapshotReading = new LastSnapshotReading({
    // read-scoped: none — a factory typed LastSnapshotReader (read only); the text it returns is masked inside Redaction.read in LastSnapshotReading.read before it leaves
    store: id => new FileLastSnapshotStore(sessionFiles.root(id), id),
    redaction: kernel.redaction,
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
  });

  // What a feature builds that this composition's ports reach lazily: the turn watch's wake-up, the managed worktrees and
  // the moves. Assigned when the features register, read only when a call is made.
  const late: LateBindings = {};
  const typedTexts = new TypedTexts(() => kernel.clock.nowMs());
  late.tailLook = tails.look;
  late.processIdentity = async ferret => await (await service.harness(ferret))?.processIdentity?.();
  const lateOf = <T>(held: T | undefined, feature: string): T => {
    if (held === undefined) throw new Error(`ferrets: the ${feature} feature is not registered`);
    return held;
  };
  /** The `logins:<kind>` provider that holds the named login, or why none does. */
  const loginKindOf = (login: string): Result<LoginKind, string> => {
    const kinds = [...hooks.providers(Logins).values()];
    if (kinds.length === 0) return err(`no login provider is running, so the login ${login} cannot be used`);
    const kind = kinds.find(candidate => candidate.holds(login));
    return kind === undefined
      ? err(`there is no login named ${login} on this machine, so the ferret was not started`)
      : ok(kind);
  };
  const answered = async <T>(login: string, read: () => Promise<T>): Promise<Result<T, string>> => {
    try {
      return ok(await read());
    } catch {
      return err(`the login ${login} could not be read, so the ferret was not started`);
    }
  };
  // What features add to a launch (a pane variable each); sealed once they have registered, below.
  const launch = new LaunchStepRegistry();
  launch.guard({
    id: 'ferrets.launched-here',
    paneOpened: async ({ record }) => {
      launchedHere.add(record.id);
      return { allow: true };
    },
  });
  /** What a runtime serves: Runtimes alone answers, within the time its other answers have. */
  const catalogOfRuntime = async (runtime: string) => {
    const found = hooks.provider(RuntimeStart, RUNTIME_START_KEY);
    return found === 'unavailable' ? undefined : await found.catalog?.(runtime);
  };
  const startDeadline = deadlineOn((delayMs, fire) => kernel.clock.after(milliseconds(delayMs), fire));
  const servicePorts = {
    machineHold: () => kernel.loop?.machineHold?.(),
    launchEnvironment,
    recordLaunchSecrets: async (ferret, names) => {
      await kernel.state.write(FerretLaunchSecretFiles, { names: [...new Set(names)].sort() }, ferret);
    },
    // Every start, stop and revive writes its cause here first (Warden piece 39); the owner's stop sticks through it.
    causes: createCauseLedger({
      store: stateCauseStore(kernel.state),
      boot: hostBootId(kernel.hostFacts, kernel.spawn),
      now: () => kernel.clock.now(),
    }),
    launchBasis: {
      write: async (ferret, basis) => await kernel.state.write(FerretLaunchBasisFiles, basis, ferret),
      forget: async ferret => await kernel.state.remove(FerretLaunchBasisFiles, ferret),
    },
    harnessVersion: async (key, options) => await harnessVersionOf(key, options),
    // What a launch loaded, as names and sizes (the Context view's fixed load); the instruction files are sized through the
    // ferret's own fenced `work` root, so a path out of it answers nothing.
    launchRecord: {
      write: async (ferret, record) => await kernel.state.write(FerretLaunchRecordFiles, record, ferret),
      forget: async ferret => await kernel.state.remove(FerretLaunchRecordFiles, ferret),
      rules: async (ferret, rules) => await kernel.state.write(FerretRulesReadFiles, rules, ferret),
      files: async ferret => {
        const root = kernel.roots.root('work', { ferret });
        const found = await Promise.all(
          LAUNCH_INSTRUCTION_FILES.map(async name => {
            const checked = root.resolve(name);
            if (!checked.ok) return undefined;
            const text = await root.readText(checked.value, 4 * 1024 * 1024).catch(() => undefined);
            return text === undefined ? undefined : { name, bytes: Buffer.byteLength(text, 'utf8') };
          }),
        );
        return found.filter(file => file !== undefined);
      },
    },
    ready,
    // Every start asks it (secure-browser.ts), so no caller of `FerretsApi.start` can skip a project's secure default.
    projectSecureBrowser: async folder => await projectSecureBrowser(folder),
    wholeRoster: () => hydrated && !missingRecord,
    archived: archivedSummaryReader(kernel.state, registry),
    archivedRecord: archivedRecordReader(kernel.state, registry),
    archivedAddress: reference => {
      const found = addressOf(reference);
      if (found.kind === 'session') return { kind: 'ferret', id: found.id as FerretId };
      if (found.kind === 'ambiguous')
        return { kind: 'ambiguous', message: ambiguousAgentAddressMessage(found.name, found.candidates) };
      return { kind: 'unknown' };
    },
    launchSteps: launch,
    session: sessionFiles.port,
    claims,
    systemCallsign: async prefix => await systemCallsigns.next(prefix),
    now: () => kernel.clock.now(),
    newId: () => mintId(kernel.clock.nowMs()),
    newName: taken =>
      DEFAULT_CALLSIGN_POOL.find(candidate => !taken(candidate)) ?? `ferret-${randomBytes(3).toString('hex')}`,
    save: async (record: FerretRecord) => await kernel.state.write(FerretFiles, record, record.id),
    saveTokens,
    // ONE queue and ONE cut-off fact with the lifecycle (`SessionFiles`): a start, a stop and a resume here and a
    // lifecycle's launch of the same ferret never interleave, and a cut-off is read from and written to both halves.
    serial: sessionFiles.serial,
    // The same gate the lifecycle's stop wait and the interrupted-launch reconciler read: this service's launches register in it.
    launches: sessionFiles.launchGate,
    cutOffMark: sessionFiles.cutOffMark,
    // A resume refuses over a stop nobody confirmed: the state document says `kill_failed` (a missing one says nothing).
    stopUnconfirmed: async ferret => {
      const id = tryParseSessionId(ferret);
      return id !== undefined && stopUnconfirmedIn(await sessionStore.readState(id));
    },
    harness: harnessOf,
    harnessKeys: () => [...harnessKeysFrom(hooks)],
    runner: runnerOf,
    // A NEW ferret has no record yet: its runner is asked for by the key it will be stamped with.
    runnerFor: key => {
      const found = hooks.provider(Runners, key);
      return found === 'unavailable' ? undefined : found;
    },
    decide: async input => {
      relocations.assert(input.ferret, input.realFolder ?? input.folder);
      // RULING #43: today's pack.admit was mandatory for a child start, and Packs owns that answer on start.decide. A
      // child start or resume is admitted only when Packs ITSELF answered (its yes, or its no with its reason); no
      // answer from Packs (absent, failed, a hang, a throw, garbage) is 503 `helper_admission_unavailable`, before
      // anything is written or launched. The kernel bounds and normalizes every taker, Packs included. `by: 'resume'`
      // is set here by Ferrets' own resume, never by a caller (a start's `by` cannot name it).
      const decision = helperDecision(input, await hooks.decideAnswered(StartDecide, input));
      if (decision === 'unanswered') throw noHelperAdmission();
      return decision;
    },
    mutationAllowed: id => relocations.assert(id),
    // Bounds Runtimes' answers below on the kernel clock (RUNTIME_START_DEADLINE_MS).
    after: (delayMs, fire) => kernel.clock.after(milliseconds(delayMs), fire),
    // Which harness and login a runtime starts with: Runtimes alone answers. With no Runtimes a start that names a
    // runtime is refused here, never launched signed out.
    runtimeStart: async (runtime, harness, mode) => {
      const found = hooks.provider(RuntimeStart, RUNTIME_START_KEY);
      return found === 'unavailable'
        ? {
            ok: false,
            sentence: `runtime ${runtime} cannot be started: the Runtimes plugin is not running, so its login cannot be found`,
          }
        : await found.resolve(runtime, harness, mode);
    },
    // Whether the model a start names is one its runtime serves: Runtimes alone answers (its catalogue), bounded on the
    // kernel clock like its other answers; with no provider the runtime cannot say, and the start goes on as it was.
    modelRefusal: startModelRefusal(catalogOfRuntime, startDeadline),
    defaultModel: startDefaultModel(catalogOfRuntime, startDeadline),
    // The machine's default runtime, for a start that chose nothing: Runtimes alone answers; with no provider there is none.
    defaultRuntime: async () => {
      const found = hooks.provider(RuntimeStart, RUNTIME_START_KEY);
      return found === 'unavailable' ? undefined : await found.defaultRuntime?.();
    },
    // Which runtime, model and effort a `--auto` start runs on: Packs alone answers; with no provider the start is refused,
    // never put on the machine's default runtime.
    chooseStart: async input => {
      const found = hooks.provider(StartChoose, START_CHOOSE_KEY);
      return found === 'unavailable' ? { ok: false, sentence: AUTO_NO_CHOOSER } : await found.choose(input);
    },
    previewStart: async input => {
      const found = hooks.provider(StartChoose, START_CHOOSE_KEY);
      return found === 'unavailable'
        ? { ready: true, sentence: AUTO_NO_PREVIEW, unknown: true }
        : await found.preview(input);
    },
    // Whether a login named with no runtime may be spent: Runtimes alone answers, the same check a runtime's login passes.
    loginStart: async (login, harness) => {
      const found = hooks.provider(RuntimeStart, RUNTIME_START_KEY);
      return found === 'unavailable'
        ? {
            ok: false,
            sentence: `login ${login} cannot be started: the Runtimes plugin is not running, so it cannot be checked`,
          }
        : await found.login(login, harness);
    },
    launchParts: () => [
      ...hooks.contributions(LaunchParts).map(contribution => contribution.item),
      ...(late.ownKill === undefined ? [] : [late.ownKill]),
      standingRulesSource(needs.asks.rulesOf),
    ],
    daemonPath: () => kernel.hostFacts.launchGuard().searchPath,
    launchFailed: (step, errorClass) => log.warn('a launch failed', { step, error: errorClass }),
    // The kind that HOLDS the login answers (`LoginKind.holds`): no kind trial, no caught throw. Each failure is a
    // fixed sentence; a Logins error is never quoted, because it can sit beside a credential.
    loginEnv: async (login, harness) => {
      const kind = loginKindOf(login);
      if (!kind.ok) return kind;
      return await answered(login, async () => await kind.value.env(login, harness));
    },
    // What Ferretry sets so the harness is signed in (`LoginKind.launchEnvironment`); a kind with none adds none.
    loginLaunchEnv: async (login, harness) => {
      const kind = loginKindOf(login);
      if (!kind.ok) return kind;
      const launch = kind.value.launchEnvironment;
      if (launch === undefined) return ok({});
      try {
        return await launch.call(kind.value, login, harness);
      } catch {
        return err(`the login ${login} could not be read, so the ferret was not started`);
      }
    },
    // A harness's `login-ended` dialog, passed to the kind that holds the login (`LoginKind.hintEnded`): Logins reads its file
    // soon and only that read decides. Nothing awaited, nothing quoted; a kind with no entry ignores it.
    untyped: fields => log.warn('a turn did not get into the pane opened for it', fields),
    owedFirst: (ferret, outcome) => logOwedFirstTask(log, ferret, outcome),
    loginHint: login => {
      const kind = loginKindOf(login);
      if (!kind.ok) return;
      try {
        kind.value.hintEnded?.(login);
      } catch {
        // A hint that cannot be passed on changes nothing: Logins' own health pass reads the file anyway.
      }
    },
    // The two account ids a login signs a harness in as (`LoginKind.account`), through the SAME kind resolver; a kind with none,
    // an unreadable file or a hook that throws answers nothing, and the harness then judges the conversation without them.
    loginAccount: async (login, harness) => {
      const kind = loginKindOf(login);
      if (!kind.ok || kind.value.account === undefined) return undefined;
      try {
        return await kind.value.account.call(kind.value, login, harness);
      } catch {
        return undefined;
      }
    },
    // The sign-in FILE a login hands its harness (`LoginKind.credential`), through the SAME kind resolver; a kind with none
    // answers `none`, and a hook that throws is `unavailable` with a fixed sentence (a Logins error is never quoted).
    loginCredential: async (login, harness) => {
      const kind = loginKindOf(login);
      if (!kind.ok) return { kind: 'unavailable', sentence: kind.error };
      const credential = kind.value.credential;
      if (credential === undefined) return { kind: 'none' };
      try {
        return await credential.call(kind.value, login, harness);
      } catch {
        return {
          kind: 'unavailable',
          sentence: `the login ${login} could not be checked, so the ferret was not started`,
        };
      }
    },
    machineCredential: async harness => {
      const unavailable = {
        kind: 'unavailable' as const,
        sentence: `the machine sign-in for ${harness} could not be checked, so the ferret was not started`,
      };
      const source = hooks.provider(MachineCredentials, harness);
      if (source === 'unavailable') return unavailable;
      try {
        return await source.credential();
      } catch {
        return unavailable;
      }
    },
    openingAttachments: () => {
      const found = hooks.provider(OpeningAttachments, OPENING_ATTACHMENTS_KEY);
      return found === 'unavailable' ? undefined : found;
    },
    conversationStage: () => {
      const found = hooks.provider(ConversationStage, CONVERSATION_STAGE_KEY);
      return found === 'unavailable' ? undefined : found;
    },
    sitrepSources: () => hooks.contributions(SitrepLines).map(contribution => contribution.item),
    instructions: () => kernel.snapshot.current().instructions,
    folder: path => {
      if (!path.startsWith('/')) return err('the folder must be an absolute path');
      return ok(path as FencedPath);
    },
    // The launch folder's identity, captured where it is first checked and re-verified as the last step before the
    // harness starts (the kernel's bound directory).
    bindFolder: async path => {
      const bound = await kernel.paths.bindDirectory(path);
      if (!bound.ok) return err(bound.error.message);
      return ok({
        insideStateHome: bound.value.insideStateHome,
        realPath: bound.value.realPath,
        verify: async () => {
          const held = await bound.value.verify();
          return held.ok ? ok(undefined) : err(held.error.message);
        },
      });
    },
    // The folder the ferret will really work in, judged by the kernel's identity fence (a work folder or a link swapped
    // in after the route's check lands here).
    stateHomeHolding: async path => await kernel.paths.stateHomeHolding(path),
    delivered: (ferret, text) => {
      if (text !== undefined) typedTexts.remember(ferret, text);
      late.wakeTurnWatch?.(ferret);
      tails.refresh(ferret);
    },
    changed: payload => {
      // Also a turn that began (idle -> working, seen by the turn watch): a /clear or a resume typed in the terminal makes a new transcript.
      tails.refresh(payload.ferret);
      followStatus(payload.ferret, payload.state, 'lifecycle');
      if (payload.state === 'stopped') {
        transcripts.forget(payload.ferret);
        typedTexts.forget(payload.ferret);
        removeEnvironment(payload.ferret);
      }
      hooks.observe(FerretChanged, payload);
      late.ferretChanged?.(payload);
      // A prompt that appeared, was followed by another or went away under a ferret at rest moves nothing the registry keeps, so
      // the registry tells no page of it. Told here, once per recorded turn, or a card waits for the page's next slow read.
      if (payload.change === 'state' && payload.previous === payload.state) {
        generation += 1;
        announcements.push({ ferret: payload.ferret, state: payload.state, generation });
      }
    },
    stopping: ferret => {
      hooks.observe(FerretStopping, { ferret });
    },
    lastSnapshot: async (ferret, runner, handle, deadPane) =>
      await lastSnapshots.capture(ferret, runner, handle, deadPane),
    started: payload => {
      tails.refresh(payload.ferret);
      hooks.observe(FerretStarted, payload);
    },
    saveDetails: async (ferret, details) => await kernel.state.write(FerretDetailsFile, details, ferret),
    // A stopped ferret holds no declared wait and no declared long work; the credit it banked stays.
    endWait: async ferret => {
      if (registry.waitingOf(ferret) === undefined && registry.workingOf(ferret) === undefined) return;
      const { waiting: _ended, working: _over, ...kept } = await parkedFile(ferret);
      await kernel.state.write(FerretWaitFiles, kept, ferret);
      registry.putWaiting(ferret, undefined);
      registry.putWorking(ferret, undefined);
    },
    history: appendHistory,
    limits: () => kernel.config.file(LimitsConfigFile),
    pinnedAt: async () => await agentPins.pinnedAt(),
    tags: async () => await ferretTags.marks(),
    // `signal done` writes the summary (Packs' result and Clean up read it); a ferret that has not finished has none.
    // A file that is not there is no summary (`undefined`); one that is there and cannot be read is a failure, never "none".
    summaryText: async ferret => {
      const read = await kernel.state.read(FerretSummaryFiles, ferret);
      if (!read.ok) throw new Error(`summary.md of ${ferret} could not be read`);
      return read.value === undefined ? undefined : new TextDecoder().decode(read.value);
    },
    // The ferret's own `work` root decides: the folder must lie inside what the registry holds for THAT ferret, outside
    // the daemon's fence, and its links are resolved before the check. A refusal answers no folder (fails closed).
    realPath: async (ferret, folder) => {
      const root = kernel.roots.root('work', { ferret });
      const checked = root.resolve(folder);
      return checked.ok ? await root.realPath(checked.value) : undefined;
    },
    // `.git/HEAD` and a worktree's `.git` pointer, as bounded text: through the same `work` root, so a path out of it, a
    // link out of it or an unreadable file answers nothing. A device file or a pipe is refused by the root's own read.
    readWorkText: async (ferret, path, limitBytes) => {
      const root = kernel.roots.root('work', { ferret });
      const checked = root.resolve(path);
      if (!checked.ok) return undefined;
      return await root.readText(checked.value, limitBytes).catch(() => undefined);
    },
    // The registry the worktrees module keeps (built below); read only, through its own lifecycle chain.
    managedWorktrees: async () => await lateOf(late.worktrees, 'worktrees').service.records(),
    relocateWorktrees: async (from, to) => await lateOf(late.worktrees, 'worktrees').service.relocate(from, to),
    // Bound below, once the moves are built (the moves resume through this very service).
    move: async (ferret, runtime, options) =>
      await lateOf(late.moves, 'moves').move.move(ferret, {
        agent: runtime,
        ...(options.model === undefined ? {} : { model: options.model }),
        allowContextDowngrade: options.allowContextDowngrade ?? false,
        forceInflight: options.forceInflight ?? false,
        ...(options.expectedAgent === undefined ? {} : { expectedAgent: options.expectedAgent }),
        ...(options.keep === undefined ? {} : { keep: options.keep }),
        ...(options.conversation === undefined ? {} : { conversation: options.conversation }),
        ...(options.note === undefined ? {} : { note: options.note }),
        ...(options.lastLook === undefined ? {} : { lastLook: options.lastLook }),
        ...(options.afterPane === undefined ? {} : { afterPane: options.afterPane }),
        ...(options.actor === undefined ? {} : { actor: options.actor }),
        ...(options.movedBy === undefined ? {} : { movedBy: options.movedBy }),
        origin: options.origin,
      }),
    moveKeep: async ferret => await lateOf(late.moves, 'moves').move.keep(ferret),
    // The agent's own background jobs, read from the moves module: for the Warden's port alone.
    agentJobs: {
      blocking: async ferret => await lateOf(late.moves, 'moves').move.blockingJobs(ferret),
      stop: async (ferret, stillMay) => await lateOf(late.moves, 'moves').move.stopJobs(ferret, stillMay),
      refusal: async (ferret, runtime, keep) =>
        await lateOf(late.moves, 'moves').move.refusal(ferret, { agent: runtime, model: keep.model, keep }),
    },
    // What the pane is asking (`FerretsApi.prompt`, U4): the turn watch's record, masked again on the way out.
    promptState: async ferret => {
      const state = SessionStateSchema.safeParse(
        await sessionStore.readState(ferret as unknown as SessionId).catch(() => undefined),
      );
      if (!state.success) return { unreadable: true };
      return await kernel.redaction.read(scope => promptOf(state.data, text => scope.text(text)));
    },
    // The stored last screen (`FerretsApi.lastSnapshot`): masked again with the Vault's values now; no frame on any failure.
    storedLastSnapshot: async ferret => await lastSnapshotReading.read(ferret),
    vault: needs.vault,
    asks: needs.asks,
    leases: conversationLeases,
  } satisfies FerretsPorts & Required<Pick<FerretsPorts, 'serial' | 'cutOffMark'>>;
  // A write to an archived ferret brings it back first (`revivingService`); the relocation fence is checked inside it.
  const service = revivingService(
    relocations.guard(new FerretsService(registry, tokens, servicePorts)),
    reviveForWrite,
  );
  // The start reservations (a worker-db file) and the one gate every start with a request id goes through.
  const reservations = lazyReservations({ workers: kernel.workers, url: RESERVATIONS_WORKER_URL, clock: kernel.clock });
  kernel.lifecycle.onStop(reservations.stop);
  // Rows past 7 days go once a day, chunk by chunk, on the worker lane (never the main thread).
  kernel.jobs.add({
    id: 'reservations-sweep',
    schedule: { every: milliseconds(24 * 60 * 60 * 1000) },
    lane: 'worker',
    run: async () => await reservations.sweep().catch(() => undefined),
  });
  const startGate = createStartGate({
    reservations,
    service,
    newId: () => service.core.ports.newId(),
    record: ferret => registry.get(ferret),
    runnerOf,
    queued: ferret => late.startLine?.has(ferret) === true,
  });

  // The transcript, through the harness that wrote it (U5): the proof of WHICH file is a ferret's is the harness's, so
  // Ferrets opens no transcript path. The turn fold and both stream sources read it here.
  const transcripts = new HarnessTranscript(
    ferret => {
      const key = registry.get(ferret)?.harness;
      return key === undefined ? undefined : harnessOf(key);
    },
    ferret => registry.get(ferret)?.harness,
  );

  /**
   * The model a ferret is really running (today's `displayModel`): what the harness last reported, then its configured
   * model, then the wrapper's hint. A ferret whose config cannot be read falls back to the model it was started with.
   */
  const displayModelOf = async (ferret: FerretId): Promise<string | undefined> => {
    const summary = registry.summary(ferret);
    if (summary === undefined) return undefined;
    const id = ferret as unknown as SessionId;
    const config = SessionConfigSchema.safeParse(await sessionStore.readConfig(id).catch(() => undefined));
    const state = SessionStateSchema.safeParse(await sessionStore.readState(id).catch(() => undefined));
    return displayModel(
      config.success ? config.data : { model: summary.model, modelHint: '' },
      state.success ? state.data : {},
    );
  };

  /**
   * What a ferret's own documents say that the insights index needs (today's analytics candidate source): the SELECTED
   * model and the send counter, from the same two documents `displayModelOf` reads. A ferret whose pair does not parse
   * says nothing, so an index row is never assembled from a document the schema rejected.
   */
  const ingestEvidenceOf = async (ferret: FerretId): Promise<FerretIngestEvidence | undefined> => {
    // An archived ferret left memory, not the disk: its documents are read by id like any other's.
    if (registry.summary(ferret) === undefined && !registry.lineage.isArchived(ferret)) return undefined;
    const id = ferret as unknown as SessionId;
    const config = SessionConfigSchema.safeParse(await sessionStore.readConfig(id).catch(() => undefined));
    const state = SessionStateSchema.safeParse(await sessionStore.readState(id).catch(() => undefined));
    return config.success && state.success ? ingestEvidence(config.data, state.data) : undefined;
  };

  /**
   * The sign-in a ferret spent over time, from its record's launch evidence. An archived ferret left memory, not the disk: its
   * record is read by id (a read never revives it), so its figures are not marked "launch history could not be read". `undefined`
   * for a ferret that is neither in memory nor archived, or whose record cannot be read.
   */
  const loginTimelineOf = async (ferret: FerretId): Promise<FerretLoginTimeline | undefined> => {
    const record = registry.get(ferret);
    if (record !== undefined) return loginTimeline(record);
    if (!registry.lineage.isArchived(ferret) || registry.lineage.isPurged(ferret)) return undefined;
    const read = await readFerretDocuments(kernel.state, ferret);
    return read.kind === 'read' ? loginTimeline(read.documents.record) : undefined;
  };

  /** The ferret an id or a name addresses; a name two ferrets hold on one footing addresses none. */
  const resolveFerret = (reference: string): FerretId | undefined => {
    const resolution = addressOf(reference);
    return resolution.kind === 'session' ? (resolution.id as FerretId) : undefined;
  };

  /** The ferret a path names: an exact id, or a name (a live holder wins; two on one footing are refused). */
  const pathFerret = async (call: CallContext): Promise<FerretId> => {
    await ready();
    const raw = decodeParameter(call.params.get('ferretId') ?? '');
    if (raw === undefined || raw === '')
      throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_session_id');
    const resolution = addressOf(raw);
    if (resolution.kind === 'session') {
      await reviveForWrite(resolution.id as FerretId, call.request.method);
      return resolution.id as FerretId;
    }
    if (resolution.kind === 'ambiguous')
      throw new ApiError(409, ambiguousAgentAddressMessage(resolution.name, resolution.candidates), 'ambiguous_name');
    return refuseUnknown(raw);
  };

  /**
   * Whether the folder a ferret is started in lies inside the state home, by BOTH of the kernel's fences: the name-and-link
   * fence (`stateHomeHolding`: as named, on every link hop, by real path and by identity up to `/`) and the bound directory
   * (`bindDirectory`: the identity the launch will hold, the same fence the owner roots use). Either one holding refuses.
   * A folder that is not a directory is not inside anything by the bound directory (the start refuses it as a folder); a
   * fence the kernel cannot compute, from either, fails closed for an agent with today's 503 `state_home_unresolved`, and
   * never with a lexical stand-in or a fallback to "not inside". The file browser needs none: the pin a work root hands out
   * judges every walk beneath it against the kernel's fence itself (S40, S47).
   */
  const stateHomeReach: StateHomeLaunchReach = {
    holding: async path => {
      const named = await kernel.paths.stateHomeHolding(path);
      if (named !== undefined) return named;
      const bound = await kernel.paths.bindDirectory(path);
      if (!bound.ok) {
        if (bound.error.reason === 'not_a_directory' || bound.error.reason === 'not_absolute') return undefined;
        throw new Error(bound.error.message);
      }
      return bound.value.insideStateHome ? bound.value.realPath : undefined;
    },
  };

  /**
   * The folders a governed device may start a ferret in as an ordinary act (v4 `knownLaunchRoots`): the projects the
   * owner registered, then the managed worktree root. With Projects off the list is empty, so a governed start is
   * terminal access (`terminal.use`): narrower, never wider. A throw from Projects is NOT an empty list: it propagates.
   */
  const knownLaunchRoots = async (): Promise<readonly string[]> => {
    const found = hooks.provider(LaunchRoots, LAUNCH_ROOTS_KEY);
    const projects = found === 'unavailable' ? [] : await found.roots();
    const managedRoot = lateOf(late.worktrees, 'worktrees').managedRoot;
    return managedRoot === undefined ? projects : [...projects, managedRoot];
  };

  /**
   * Whether the project holding `folder` wants secure browsing by default. The folder is asked as spelled AND as it really
   * is (a symlink or `..` must not step out of a project's default); with Projects off, or a folder that cannot be bound, nothing is asked.
   */
  const projectSecureBrowser = async (folder: string): Promise<boolean> => {
    const found = hooks.provider(LaunchRoots, LAUNCH_ROOTS_KEY);
    if (found === 'unavailable' || found.secureBrowser === undefined) return false;
    const bound = await kernel.paths.bindDirectory(folder).catch(() => undefined);
    const real = bound?.ok === true ? [bound.value.realPath] : [];
    return await found.secureBrowser([folder, ...real]);
  };

  /** What the project holding `folder` is called, for a card the owner reads; none when nobody can say. */
  const projectNameOf = async (folder: string): Promise<string | undefined> => {
    const found = hooks.provider(LaunchRoots, LAUNCH_ROOTS_KEY);
    if (found === 'unavailable' || found.projectName === undefined) return undefined;
    const bound = await kernel.paths.bindDirectory(folder).catch(() => undefined);
    const real = bound?.ok === true ? [bound.value.realPath] : [];
    return await found.projectName([folder, ...real]).catch(() => undefined);
  };

  /** S47: an agent reaches only its own ferret and its helpers'; a person is unaffected. */
  const agentMayReach = (call: CallContext, target: FerretId): void => {
    if (!callerIsAgent(call)) return;
    const own = callerFerret(call);
    if (own === undefined)
      throw new ApiError(
        403,
        'an agent reads only its own ferret’s files, and this request names no ferret of its own',
        NOT_OWN_FERRET_CODE,
      );
    if (!registry.mayTouch(own, target))
      throw new ApiError(
        403,
        `an agent reads only its own ferret’s files and its helpers’, and ${target} is neither`,
        NOT_OWN_FERRET_CODE,
      );
  };

  /** A ferret may stop, resume or rename itself and its helpers; a person any ferret. */
  const mayAct = (call: CallContext, target: FerretId): void => {
    const own = callerFerret(call);
    if (own !== undefined && !registry.mayTouch(own, target))
      throw new ApiError(403, `a ferret acts only on itself and its helpers, and ${target} is neither`, 'forbidden');
  };

  const sessionGit = new RunnerSessionGit(
    new KernelGitRunner({
      // A string folder is one this module already fenced (a scratch folder); a held directory is the kernel's pin.
      runBytes: async (program, args, { cwd, ...rest }) =>
        await kernel.spawn.runBytes(program, args, {
          ...rest,
          ...(cwd === undefined ? {} : { cwd: cwd as FencedPath | PinnedWorkingDirectory }),
        }),
    }),
    new KernelDiffScratch(kernel.scratch),
  );
  const home = realHomeOf(kernel);
  const sessionFilesystemOf = (ferret: string): SessionFilesystem =>
    new SessionFilesystem(
      new KernelSessionRootPinner(kernel.roots.root('work', { ferret: ferret as FerretId })),
      sessionGit,
      () => kernel.clock.nowMs(),
      home.current(),
    );

  const parseJson = (text: string): unknown => {
    if (text.trim() === '') return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiError(400, 'the request body is not JSON', 'invalid_json');
    }
  };
  const body = async (call: CallContext): Promise<unknown> => parseJson(await call.request.text());

  // The harness version installed now (`discover()`, which may start the tool to ask), kept for a minute per harness: the cache
  // holds the READ (concurrent callers share one probe) and a launch asks for a fresh one that replaces it. A harness that
  // cannot be read answers nothing, and nothing is never compared.
  const harnessVersionOf = harnessVersionReader<HarnessKey>({
    discover: async key => await harnessOf(key)?.discover(),
    nowMs: () => kernel.clock.nowMs(),
    ttlMs: 60_000,
  });
  // Whether a RUNNING ferret needs a restart, and why (docs/launch-settings.md, "Restart only when it is needed"): only for
  // what a restart alone applies. The harness it runs was upgraded, its login's key changed, or a launch setting the person
  // changed (runtime, login, model, or the harness's own settings, hooks and permission mode). The words of Ferretry's own instructions never mark
  // a ferret. Nothing recorded, a stopped ferret or a read that fails answers nothing: a restart is only ever taken on proof.
  const outdatedFor = async (ferret: FerretId): Promise<readonly OutdatedReason[]> => {
    const record = registry.get(ferret);
    if (record === undefined || record.state === 'stopped') return [];
    const launched = await kernel.state.read(FerretLaunchBasisFiles, ferret);
    if (!launched.ok || launched.value === undefined) return [];
    const harness = harnessOf(record.harness);
    const drift = await harness?.launchSettings?.(ferret).catch(() => undefined);
    const model = registry.detailsOf(ferret)?.options?.model;
    const version = await harnessVersionOf(record.harness);
    const { login } = record;
    const keyChanged =
      login !== undefined &&
      (await loginKeyChanged({
        launched: async () => {
          const names = await kernel.state.read(FerretLaunchSecretFiles, ferret);
          const launch = await kernel.state.read(FerretLaunchRecordFiles, ferret);
          if (!names.ok || !launch.ok || names.value === undefined || launch.value === undefined) return undefined;
          return { names: names.value.names, at: launch.value.at };
        },
        loginNames: async () => {
          const env = await servicePorts.loginEnv(login, record.harness);
          return env.ok ? secretReferencesIn(JSON.stringify(env.value)) : [];
        },
        written: async () => await needs.vault.names(),
      }).catch(() => false));
    return outdatedReasons(
      launched.value,
      {
        ...(version === undefined ? {} : { harnessVersion: version }),
        ...(record.runtime === undefined ? {} : { runtime: record.runtime }),
        ...(record.login === undefined ? {} : { login: record.login }),
        ...(model === undefined ? {} : { model }),
      },
      drift?.kind === 'drifted' ? drift.sections : [],
      { harness: harness?.facts.displayName ?? record.harness },
      keyChanged,
    );
  };
  // The same answer as a MARK on the list and the view (today's `withOutdated`, 5 s): advice, never a restart decision.
  const outdatedMarks = outdatedMark({ outdated: outdatedFor, nowMs: () => kernel.clock.nowMs(), ttlMs: 5_000 });
  /** Whether the archive took this ferret out of the live set (a read: it writes nothing and revives nothing). */
  const isArchived = (ferret: string): boolean => sessionStore.isArchived(ferret as unknown as SessionId);
  /** Brings an archived ferret back into the live set; nothing for one that is live. */
  const reviveArchived = async (ferret: string): Promise<void> => {
    if (!isArchived(ferret)) return;
    await sessionStore.retainSession(ferret as unknown as SessionId);
  };

  /** A wake-up for views (the ferret list re-reads): a change the registry does not carry (a pin) says so. */
  const publishChanged = (ferret: string): void => {
    generation += 1;
    fleetSync.pinChanged(ferret);
    kernel.events.publish(FerretsChanged, { ferret, generation });
  };

  // One composition, handed to every feature in `./features/*.feature.ts` (listed by the generator into
  // `./generated/features.ts`): each adds its own routes, sockets, jobs and port members. This file keeps the stores, the
  // service and the shared guards; a new feature adds a file there and edits nothing here.
  const context: FerretsContext = {
    tailHead: ferret => tails.port.tailView?.(ferret)?.all().at(-1)?.version,
    relocations,
    daemon: ctx,
    kernel,
    hooks,
    needs,
    log,
    runnerOf,
    registry,
    service,
    startGate,
    reservations,
    sessionStore,
    sessionFiles,
    launch,
    ready,
    storeLoaded,
    archiveRead,
    heldClaims,
    appendHistory,
    leases: conversationLeases,
    eventSource,
    agentPins,
    ferretTags,
    pinClock,
    transcripts,
    followStatus,
    removeEnvironment,
    typedTexts,
    parkedFile,
    sessionFilesystemOf,
    sessionGit,
    displayModelOf,
    ingestEvidenceOf,
    outdated: { reasons: outdatedFor, marks: outdatedMarks },
    linkChanged: ferret => fleetSync.changed(ferret),
    resolveFerret,
    reviveForWrite,
    // Reads its own writes: what the index holds in memory is committed before the database is asked who is due.
    lineageStore: gatedLineageReads(lineageStore, lineageDurable),
    lineageFlush: async () => await lineageDurable.flush(),
    pathFerret,
    mayAct,
    agentMayReach,
    parseJson,
    body,
    stateHomeReach,
    knownLaunchRoots,
    projectNameOf,
    publishChanged,
    isArchived,
    reviveArchived,
    archivedSummary: archivedSummaryReader(kernel.state, registry),
    late,
  };
  const served = registerFeatures(features, context);
  // No launch runs on a half-filled list: a feature that registers a store after this throws at boot.
  launch.seal();

  return {
    // Ferretry's own pkill and killall come first for every ferret (the `own-kill` feature fills it in).
    doctor: { 'own-kill': async () => await late.ownKillDoctor?.() },
    provides: {
      ferrets: perNeeder(needer => ({
        ...ferretsPort(service, needer.id, startGate),
        ...tails.port,
        // What the features add to the port (a read each owns, `lastAutoResume` among them).
        ...forkPortFor(
          needer.id,
          scratchPortFor(
            needer.id,
            worktreePortFor(needer.id, relocationPortFor(needer.id, overPortFor(needer.id, served.port))),
          ),
        ),
        displayModel: displayModelOf,
        launchRecord: async ferret => {
          const read = await kernel.state.read(FerretLaunchRecordFiles, ferret);
          return read.ok ? read.value : undefined;
        },
        // One folder of a ferret's tree for the composer's `@` menu, through the file browser's own service and fence.
        listFolder: folderLister({
          folderOf: id => registry.get(id)?.folder,
          filesystem: sessionFilesystemOf,
          mayTouch: (caller, target) => registry.mayTouch(caller, target),
        }),
        ingestEvidence: ingestEvidenceOf,
        // Projects' file reader ALONE gets the person's masked read below a registered folder (the same service, pinner and answer as fs/file).
        ...projectFileMember(needer.id, {
          roots: kernel.roots,
          git: sessionGit,
          redaction: kernel.redaction,
          nowMs: () => kernel.clock.nowMs(),
          home: () => home.current(),
        }),
        // The archive as the lineage index holds it, in memory; unknown (not empty) until the index was read.
        archivedFerrets: sinceMs =>
          hydrated && lineageRead ? registry.lineage.archivedIdsNewestFirst(sinceMs) : undefined,
        // Purged for good, or never held on this machine (no index row and no record on disk); anything unreadable is kept.
        foldersGone: async ferrets => {
          if (!(hydrated && lineageRead)) return undefined;
          const gone: FerretId[] = [];
          for (const ferret of ferrets) {
            if (registry.lineage.get(ferret)?.purge === 'done') gone.push(ferret);
            else if (
              !registry.lineage.has(ferret) &&
              (await readFerretDocuments(kernel.state, ferret)).kind === 'absent'
            )
              gone.push(ferret);
          }
          return gone;
        },
        loginTimeline: loginTimelineOf,
        // What live panes prove about their logins, read from the session documents each time and kept nowhere.
        paneLimits: async () =>
          await livePaneLimits({
            sessions: () => sessionStore.listSessions(),
            readState: async id => await sessionStore.readState(id as unknown as SessionId),
            record: id => registry.get(id as FerretId),
            nowMs: () => kernel.clock.nowMs(),
          }),
      })),
      workFolders,
      agentControl: agentControlReader(
        ferret => service.agentControl(ferret),
        ferret => registry.get(ferret)?.name,
        ferret => registry.get(ferret)?.state,
        ferret => owedAutoResume(registry.get(ferret)),
        ferret => registry.get(ferret)?.parent,
      ),
    },
    tools: {
      // Today's `instructions`: answered for the ferret the session credential names, from what ITS launch told it.
      instructions: async call =>
        await instructionsAnswer(callerFerret(call), id => launchEnvironment.read(id), kernel.identity.binaries.client),
      // A ferret changing its own model or effort: the ferret-settings feature owns it (it waits for an idle prompt).
      ferret_settings: async (call, input) =>
        (await late.settingsTool?.(call, input)) ?? {
          text: 'Ferret settings are not offered by this Ferrets.',
          isError: true,
        },
    },
    hooks: {
      // Lineage for the agenda: who exists and who started whom (Asks refuses a helper's item on it).
      // The project stamped on the ferret's record when it started; none for a ferret it does not hold (the Vault then
      // resolves the machine's secrets only).
      'secrets.ferret-projects:ferrets': ferretProjects(registry),
      'agenda.context:ferrets': ferretsAgendaContext(
        registry,
        ready,
        archivedSummaryReader(kernel.state, registry),
        async call =>
          await typedIn(call, {
            daemonId: kernel.identity.daemonId,
            handOf: hooks.contributions(TerminalRoots).find(entry => entry.item.handOf !== undefined)?.item.handOf,
          }),
      ),
      'sync.objects': ferretSyncObjects(fleetSync),
      'bearers:ferret': {
        mutationReady: () => relocations.available,
        mutationRefusal: reference => relocations.refusal(reference),
        judgeable: () => settled,
        ferretFor: (digest: BearerDigest) => {
          const ferret = tokens.ferretFor(digest);
          const record = ferret === undefined ? undefined : registry.get(ferret);
          // A failed token-store write may leave an old live digest on disk. A stopped (or absent) ferret still
          // authenticates nobody after restart, even when that stale digest survived process-failure cleanup.
          return record === undefined || record.state === 'stopped' ? undefined : ferret;
        },
        generation: () => tokens.generation(),
      },
    },
    subscribers: {
      // A revoked host's ferrets cannot be reached again: its held sends are refused, its chip goes (remote-machines feature).
      'gate.host-revoked': async ({ host }) => await late.hostRevoked?.(host),
    },
    sockets: served.sockets as NonNullable<DaemonHalf<typeof manifest>['sockets']>,
    routes: served.routes as NonNullable<DaemonHalf<typeof manifest>['routes']>,
    // Records and tokens are loaded before a listener answers, but only for so long: a state read that hangs must not keep
    // the whole daemon from listening. Past the bound it says so once and lets the daemon listen; a ferret bearer is then
    // answered 503 "still starting" (never the 401 a polling pane counts) until the load lands.
    beforeListen: async () => {
      let cancel = (): void => {};
      const late = new Promise<'late'>(resolve => {
        cancel = kernel.clock.after(milliseconds(FERRETS_READY_WAIT_MS), () => resolve('late'));
      });
      try {
        const outcome = await Promise.race([ready().then(() => 'ready' as const), late]);
        if (outcome === 'late')
          log.warn(
            'the ferret records are still loading; the daemon is listening anyway and answers ferrets "still starting" until they land',
          );
      } finally {
        cancel();
      }
    },
  };
}

/** Ferrets' daemon half (§2.2). */
export default implementDaemon(manifest, {
  workers: { reservations: RESERVATIONS_WORKER_URL, lineage: LINEAGE_WORKER_URL, 'tail-rows': TAIL_ROWS_WORKER_URL },
  build,
});
