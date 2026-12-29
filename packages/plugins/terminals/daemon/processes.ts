/**
 * A ferret's Processes tab, its Console, the attach proof and the ferret limits (today's `bin/modules/cgroups.ts`,
 * the processes / console / attach parts of `bin/modules/terminal.ts` and their mounts), composed for Terminals'
 * `build(ctx)`. Every route answers through the kernel ports it is handed; nothing here reads a clock, spawns or
 * reads the machine directly (`adapters/host/fs.ts` is the one file that does).
 *
 * WHICH PANE. Every one of these acts on the pane the tmux RUNNER recorded for the ferret (`paneOf`): pane id,
 * pid, the pid's start and the private server's session, re-observed and matched before anything is read, typed
 * or signalled (G29, G34). A name is never a candidate.
 */
import { createHash } from 'node:crypto';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { VoicePlace, VoiceRoom } from '../contract/index.ts';
import { targetRef } from '@ferretry/core-vault/contract';
import type { FerretId, KernelPorts, RedactionScope } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  CgroupFleetMemory,
  CgroupServiceWeights,
  deviceOfPath,
  hostCgroupFacts,
  HostLeftoverSlices,
  PaneSessionMemory,
  ProcCgroupPlacements,
  RunnerCgroupPaneLedger,
  ProcPaneProcesses,
  SpawnCgroupCommands,
  SysfsDiskScheduler,
  VoiceRoomReader,
  unmeasuredHostFacts,
} from './adapters/cgroups/index.ts';
import {
  hostNamedEnvironment,
  hostPid,
  hostPlatform,
  hostRuntimeDirectory,
  hostUid,
  raiseEndNumber,
} from './adapters/host/fs.ts';
import { TmuxPaneObserver } from './adapters/session/attach/index.ts';
import {
  HarnessProcessProvenance,
  ProjectMcpServers,
  RegularOutputFile,
  SigtermProcessSignal,
} from './adapters/session/processes/output-file.ts';
import { processIncarnationFor } from './adapters/session/processes/process-incarnation.ts';
import { processTreeFor } from './adapters/session/processes/process-tree.ts';
import {
  type CgroupHostFacts,
  CgroupLaunchPlanner,
  EndOrder,
  EnforcementRuntime,
  FerretLocks,
  FleetMemoryWatcher,
  agentScopeInCommand,
  agentScopeName,
  type LaunchKind,
  LIMITS_TICK_MS,
  PanePlacementGuard,
  sliceInCommand,
  outsideSentence,
  runningStrays,
  StrayPanes,
  strayPaneFinding,
  strayPaneSentence,
  LimitsService,
  SliceReaper,
  MANAGER_ENVIRONMENT_NAMES,
  busAddressOf,
  guardAwaiting,
  placementSentence,
  probeEnforcement,
  raiseRunningFerrets,
  resolveFleetExemption,
  type SessionSpawnFactsPort,
  TmuxServerPlacement,
  type TmuxServerPlacementOutcome,
  type TmuxScopeFinding,
  tmuxScopeFinding,
  type TmuxServerScopeSlot,
} from './lib/cgroups/index.ts';
import { spawnFactsOf } from './spawn-facts.ts';
import { type LimitsConfig, resolveLimits } from './lib/protocol/limits.ts';
import { limitsRoutes } from './lib/runtime/mounts/cgroups.ts';
import { attachRoutes } from './lib/runtime/mounts/session-attach.ts';
import { consoleInputRoutes } from './lib/runtime/mounts/session-console-input.ts';
import { processRoutes } from './lib/runtime/mounts/session-processes.ts';
import { type RegisteredTerminalPane, SessionAttachService } from './lib/session/attach/index.ts';
import {
  type ConsoleWatch,
  peopleAttached,
  SessionConsoleService,
  type TypingHold,
} from './lib/session/console/index.ts';
import { PaneLook } from './lib/session/pane-look.ts';
import { ProcessHistory } from './lib/session/processes/history.ts';
import type {
  ProcessProvenancePort,
  ProcessTextRedactor,
  ProcessTreePort,
  SessionTranscriptTailPort,
} from './lib/session/processes/ports.ts';
import type { ProcessIncarnation } from './lib/protocol/process-incarnation.ts';
import { SessionProcessService } from './lib/session/processes/service.ts';
import { hasSessionArguments, startEmptyServerArguments } from './lib/tmux/commands.ts';
import type { TmuxCommandPort } from './lib/tmux/contracts.ts';
import type { FerretMemoryView } from '../contract/ferret-memory.ts';
import { ferretMemoryView } from './lib/cgroups/memory-view.ts';
import { TmuxController } from './lib/tmux/controller.ts';

/** The pane the tmux runner recorded for a ferret: its runner handle (the pane id) and the identity proving it. */
export type RunnerPane = RegisteredTerminalPane;

export interface ProcessesDeps {
  readonly kernel: KernelPorts;
  /** The daemon's private tmux server. */
  readonly tmux: TmuxCommandPort;
  /** The same server through a port that never asks the scope slot (what the scope guard itself runs on). */
  readonly plainTmux: TmuxCommandPort;
  /** Where the guard that puts the server in its own scope is bound once the host's facts are known. */
  readonly serverScope: TmuxServerScopeSlot;
  /** That server's socket (absolute): the attach proof hands it to the person at this machine. */
  readonly socketPath: string;
  /** Told of every key a person types into a ferret's pane in the Console; the runner reads it for the send path. */
  readonly typing?: TypingHold;
  /** Told of every live read of a ferret's pane the app's Console makes (an open Console polls it); the Warden's "held" reads it. */
  readonly watch?: ConsoleWatch;
  readonly ferrets: Pick<FerretsApi, 'get' | 'list' | 'mayTouch'>;
  /** The pane the tmux runner recorded for this ferret, or nothing when it has none (never started, stopped). */
  paneOf(ferret: FerretId): Promise<RunnerPane | undefined>;
  /**
   * Folders whose files are never served as a process's output (the daemon's home first): a process can append
   * its output to any file its user can open, and this keeps that from reading Ferretry's own state.
   */
  readonly refusedOutputRoots: readonly string[];
  /** The CLI's binary name (`fy`), so the tools server and status line are recognised as the agent's own. */
  readonly binaryName: string;
  /** `limits.yaml` in effect (Ferrets' config). Absent: the computed defaults, disclosed in the status view. */
  readonly limits?: () => Promise<LimitsConfig>;
  /** The ferret's recent conversation, for what the harness recorded about its commands. Absent: none is read. */
  readonly transcript?: SessionTranscriptTailPort;
  /** Who started a ferret, for the Warden's exemption. Absent: its name and parent from Ferrets. */
  readonly spawnFacts?: SessionSpawnFactsPort;
  /** The host reads behind the pane proof and the looks (tests). Absent: `/proc` or `ps`, per platform. */
  readonly host?: ProcessHostReads;
}

/** What the machine is asked about a pane's processes: a pid's start, the tree under a pid, the harness's own. */
export interface ProcessHostReads {
  readonly incarnation?: ProcessIncarnation;
  readonly tree?: ProcessTreePort;
  readonly provenance?: ProcessProvenancePort;
}

/** The six routes, by manifest key. */
type ProcessRoutes = ReturnType<typeof processRoutes> &
  ReturnType<typeof consoleInputRoutes> &
  ReturnType<typeof attachRoutes> &
  ReturnType<typeof limitsRoutes>;

/** What the tmux runner asks of the limits before it starts a pane (docs/ferret-limits.md). */
interface LaunchLimits {
  /** The argv this pane must exec: the harness's command wrapped in the ferret's scope, or as it is. */
  command(ferret: string, command: readonly string[], kind?: LaunchKind): Promise<readonly string[]>;
  /** The shared agent browser's argv (Browsers): one bounded slice. */
  browserCommand(command: readonly string[]): Promise<readonly string[]>;
  /** The shell of a terminal a person opened: as it is, after the ferrets in the end order. */
  personCommand(command: readonly string[]): Promise<readonly string[]>;
  /** Makes the voice host's slice ready and says it. */
  voice(): Promise<VoicePlace>;
  /** The room voice has now, beside the ferrets. */
  voiceRoom(hostPid?: number): Promise<VoiceRoom>;
}

export interface Processes {
  readonly routes: ProcessRoutes;
  readonly limits: LaunchLimits;
  /** The read-only looks at a ferret's own pane the Warden takes (`liveness`, `paneBrowsers`). */
  readonly look: PaneLook;
  /** What the limits watcher kept at its last look (`TerminalsApi.ferretMemory`). */
  readonly memory: () => Promise<FerretMemoryView>;
  /**
   * After a pane starts: looks at where it runs and puts it back in its ferret's scope when tmux moved it out (docs/ferret-limits.md).
   * Resolves to the scope the pane now runs in when it was moved, else `undefined`. Never throws.
   */
  readonly guardPane: (ferret: string, pid: number, command: readonly string[]) => Promise<string | undefined>;
  /** The doctor's `tmux-scope` row. */
  readonly scopeDoctor: () => Promise<TmuxScopeFinding | undefined>;
  /** The memory the ferret limits are counted from, as measured when the daemon came up. */
  readonly memoryBudgetBytes: () => Promise<number>;
}

/** Every vault-scrubbed string in the Processes tab goes through ONE `Redaction.read` per answer (S17). */
export function redactorOf(read: KernelPorts['redaction']['read']): ProcessTextRedactor {
  return {
    batch: async work =>
      await read((scope: RedactionScope) =>
        work({ text: async text => (scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text)) }),
      ),
  };
}

/** A nonce per launch, so a relaunch cannot collide with a scope that is still deactivating. */
const nonce = (): string => crypto.randomUUID().slice(0, 8);

export function buildProcesses(deps: ProcessesDeps): Processes {
  const { kernel } = deps;
  const log = kernel.log.child('processes');
  const nowMs = (): number => kernel.clock.nowMs();
  const after = (ms: number, fn: () => void): (() => void) => kernel.clock.after(milliseconds(ms), fn);
  const incarnation = deps.host?.incarnation ?? processIncarnationFor(hostPlatform, kernel.spawn);
  const tree = deps.host?.tree ?? processTreeFor(kernel.spawn);
  const observer = new TmuxPaneObserver(new TmuxController(deps.tmux), incarnation);
  const attach = new SessionAttachService(
    deps.socketPath,
    { paneOf: async id => await deps.paneOf(id as FerretId) },
    observer,
  );
  const console = new SessionConsoleService(attach, deps.tmux, deps.typing);
  const provenance = deps.host?.provenance ?? new HarnessProcessProvenance(deps.binaryName, new ProjectMcpServers());
  const processes = new SessionProcessService({
    panes: attach,
    tree,
    provenance,
    files: new RegularOutputFile(),
    signals: new SigtermProcessSignal(),
    transcript: deps.transcript ?? { tail: async () => ({ kind: 'unresolved' }) },
    redactor: redactorOf(kernel.redaction.read.bind(kernel.redaction)),
    history: new ProcessHistory(),
    clock: { nowMs },
    refusedOutputRoots: deps.refusedOutputRoots,
  });

  // ─── the Warden's looks at a ferret's own pane (read only) ──────────────────────────────────────────────────────
  const look = new PaneLook({
    panes: attach,
    tree,
    provenance,
    incarnation,
    // Confirmed gone: no registration, or tmux answers that its session does not exist (today's second question).
    paneAbsent: async ferret => {
      const registered = await deps.paneOf(ferret as FerretId);
      if (registered === undefined) return true;
      return (await deps.tmux.execute(hasSessionArguments(registered.tmuxSession))).code !== 0;
    },
    consoleOpen: ferret => deps.watch?.open(ferret) ?? false,
    // The people attached to the ferret's own tmux session: any client that is not a control-mode one (the daemon's own).
    attachedClients: async ferret => {
      const registered = await deps.paneOf(ferret as FerretId);
      return registered === undefined ? undefined : await peopleAttached(deps.tmux, registered.tmuxSession);
    },
    // The visible screen of the PROVED pane, read as an act on it (a hold refuses it) and masked inside that act.
    screen: async paneId => {
      const answer = await kernel.act(targetRef('terminal', paneId), 'read', async () => {
        const captured = await deps.tmux.execute(['capture-pane', '-p', '-t', paneId]);
        if (captured.code !== 0) throw new Error(captured.stderr.trim() || `tmux exited ${captured.code}`);
        return await redactorOf(kernel.redaction.read.bind(kernel.redaction)).batch(async scrub => ({
          kind: 'content' as const,
          text: await scrub.text(captured.stdout),
        }));
      });
      return answer.ok ? answer.value.text : undefined;
    },
    digest: text => createHash('sha256').update(text, 'utf8').digest('hex'),
    nowMs,
  });

  // ─── ferret limits ──────────────────────────────────────────────────────────────────────────────────────────────
  const limitsInEffect = deps.limits ?? (async (): Promise<LimitsConfig> => ({}));
  const commands = new SpawnCgroupCommands(kernel.spawn, after);
  const spawnFacts: SessionSpawnFactsPort = deps.spawnFacts ?? spawnFactsOf(deps.ferrets);
  /** The machine, measured ONCE: a machine does not grow CPUs while a daemon runs. */
  const measured: Promise<CgroupHostFacts> = hostCgroupFacts().catch(() => unmeasuredHostFacts());
  const built = measured.then(host => {
    const enforcement = new EnforcementRuntime(async () => await probeEnforcement(host, commands), nowMs);
    const locks = new FerretLocks();
    const fleet = new CgroupFleetMemory(host, undefined, undefined, undefined, async () =>
      (await deps.ferrets.list()).filter(ferret => ferret.state !== 'stopped').map(ferret => ferret.id),
    );
    const planner = new CgroupLaunchPlanner({
      locks,
      now: nowMs,
      limits: limitsInEffect,
      host,
      commands,
      sessions: spawnFacts,
      enforcement,
      nonce,
      fleetUse: async () => await fleet.use(),
      endOrder: new EndOrder({ platform: host.platform, commands, now: nowMs }),
      managerEnvironment: () => hostNamedEnvironment(MANAGER_ENVIRONMENT_NAMES),
      // A ferret that had to start unconfined says so in the daemon log, not only in the status.
      warn: message => log.warn(message),
    });
    const ledger = new RunnerCgroupPaneLedger(
      {
        live: async () =>
          (await deps.ferrets.list()).filter(ferret => ferret.state !== 'stopped').map(ferret => ferret.id),
        paneOf: deps.paneOf,
      },
      observer,
    );
    const watcher = new FleetMemoryWatcher({
      fleet,
      memory: new PaneSessionMemory(ledger, tree),
      notes: {
        // A ferret slowed or killed for memory is said in the daemon log (its journal is Ferrets').
        note: async (sessionId, kind) =>
          log.warn(`ferret ${sessionId}: ${kind.replace('_', ' ')}`, { ferret: sessionId }),
        callsign: async sessionId => (await deps.ferrets.get(sessionId as FerretId))?.name,
      },
      now: nowMs,
      iso: ms => new Date(ms).toISOString(),
    });
    const service = new LimitsService({
      limits: limitsInEffect,
      host,
      enforcement,
      disk: new SysfsDiskScheduler(async () => await deviceOfPath(deps.refusedOutputRoots[0] ?? '/')),
      services: new CgroupServiceWeights(host),
      watcher,
      placements: new ProcCgroupPlacements(),
      daemonPid: hostPid,
      file: 'limits.yaml',
      uid: hostUid,
      clock: iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }),
    });
    // Asked once at boot, so the first status already says why nothing is enforced; never blocks the start.
    void enforcement
      .refresh()
      .then(state => {
        if (state.kind === 'direct') log.info(`ferret limits are not enforced: ${state.reason}`);
      })
      .catch(() => undefined);
    const reaper = new SliceReaper({
      slices: new HostLeftoverSlices(host, hostRuntimeDirectory()),
      commands,
      ended: async () =>
        new Set((await deps.ferrets.list()).filter(ferret => ferret.state === 'stopped').map(ferret => ferret.id)),
      stillEnded: async ferret => (await deps.ferrets.get(ferret as FerretId))?.state === 'stopped',
      locks,
      now: nowMs,
      warn: message => log.warn(message),
    });
    const room = new VoiceRoomReader({
      host,
      enforcement,
      limited: async () => (await limitsInEffect()).enabled ?? true,
      tree,
      daemonPid: hostPid,
    });
    return { host, planner, watcher, service, reaper, enforcement, ledger, room };
  });
  // The kernel's own counters are read on THIS timer only — never per request.
  kernel.jobs.add({
    id: 'ferret-limits',
    schedule: { every: milliseconds(LIMITS_TICK_MS) },
    run: async () => {
      const { host, watcher } = await built;
      const resolved = resolveLimits(await limitsInEffect(), { memoryCeilingBytes: host.memoryCeilingBytes });
      if (!resolved.enabled) return;
      if (host.platform === 'darwin') await watcher.tickWatch(resolved);
      else if (host.platform === 'linux' && host.unifiedHierarchy) await watcher.tickLinux();
    },
  });

  // Ferrets that ran before this daemon get their place in the end order once, with limits on or off (`end-first.ts`).
  let raised = false;
  kernel.jobs.add({
    id: 'ferret-end-order',
    schedule: { every: milliseconds(LIMITS_TICK_MS) },
    run: async () => {
      if (raised) return;
      const { host, ledger } = await built;
      raised =
        host.platform !== 'linux' ||
        (await raiseRunningFerrets({
          panes: async () => await ledger.live(),
          exempt: async ferret => (await resolveFleetExemption(ferret, spawnFacts)) === 'exempt',
          under: async pid => {
            const read = await tree.tree(pid);
            return read.kind === 'read' ? read.rows.map(row => row.pid) : [];
          },
          raise: raiseEndNumber,
        }));
    },
  });

  // Ended ferrets' leftover slices, a few per tick, apart from the watcher so a slow manager cannot delay it. Only where cgroups
  // are really in force (a user manager that answered), and never while limits are off.
  kernel.jobs.add({
    id: 'ferret-slice-cleanup',
    schedule: { every: milliseconds(LIMITS_TICK_MS) },
    run: async () => {
      const { host, reaper, enforcement } = await built;
      const resolved = resolveLimits(await limitsInEffect(), { memoryCeilingBytes: host.memoryCeilingBytes });
      if (!resolved.enabled || host.platform !== 'linux' || !host.unifiedHierarchy) return;
      if (enforcement.last()?.kind !== 'cgroups') return;
      await reaper.tick();
    },
  });

  // ─── the terminal server's own scope ────────────────────────────────────────────────────────────────────────────
  // On the limits cadence whether or not limits are on: a pane killed by a daemon restart is lost work either way
  // (`lib/cgroups/tmux-server.ts`). Only where a user manager can be asked: Linux, cgroup v2, a daemon that knows its
  // own cgroup. Each different sentence is said once in the daemon log.
  const serverPlacement = measured.then(host =>
    host.platform === 'linux' && host.unifiedHierarchy && host.ownCgroup !== undefined
      ? new TmuxServerPlacement({
          ownCgroup: host.ownCgroup,
          serverPid: async () => await new TmuxController(deps.plainTmux).serverPid(),
          placement: new ProcCgroupPlacements(),
          commands,
          nonce,
          busAddress: () => busAddressOf(hostNamedEnvironment(MANAGER_ENVIRONMENT_NAMES)),
          startEmptyServer: async () => (await deps.plainTmux.execute(startEmptyServerArguments())).code === 0,
          pause: async ms => await new Promise<void>(resolve => void after(ms, resolve)),
          now: nowMs,
        })
      : undefined,
  );
  let toldPlacement: string | undefined;
  const reportPlacement = (outcome: TmuxServerPlacementOutcome): void => {
    const said = placementSentence(outcome);
    if (said === undefined || said === toldPlacement) return;
    toldPlacement = said;
    if (outcome.kind === 'failed') log.warn(said);
    else log.info(said);
  };
  // Bound NOW, not once the host's facts have been read: a command that starts the server in that first instant waits
  // for the facts instead of passing unguarded. Where there is no placement (macOS, no user manager) it does nothing.
  deps.serverScope.bind(guardAwaiting(serverPlacement, reportPlacement));
  kernel.jobs.add({
    id: 'tmux-server-placement',
    schedule: { every: milliseconds(LIMITS_TICK_MS) },
    run: async () => {
      const placement = await serverPlacement;
      if (placement === undefined) return;
      reportPlacement(await placement.ensure());
    },
  });

  // ─── a pane tmux took out of its ferret's group ───────────────────────────────────────────────────────────────────
  const strays = new StrayPanes();
  const paneProcesses = new ProcPaneProcesses();
  const paneGuard = measured.then(host =>
    host.platform === 'linux' && host.unifiedHierarchy
      ? new PanePlacementGuard({
          placement: new ProcCgroupPlacements(),
          processes: paneProcesses,
          commands,
          busAddress: () => busAddressOf(hostNamedEnvironment(MANAGER_ENVIRONMENT_NAMES)),
          nonce,
          pause: async ms => await new Promise<void>(resolve => void after(ms, resolve)),
        })
      : undefined,
  );
  const callsign = async (ferret: string): Promise<string> =>
    (await deps.ferrets.get(ferret as FerretId))?.name ?? ferret;
  const guardPane = async (ferret: string, pid: number, command: readonly string[]): Promise<string | undefined> => {
    // A pane that was not wrapped (limits off, not Linux) has no scope to keep: nothing to look at.
    const scope = agentScopeInCommand(command);
    const slice = sliceInCommand(command);
    if (scope === undefined || slice === undefined) return undefined;
    try {
      const guard = await paneGuard;
      if (guard === undefined) return undefined;
      const outcome = await guard.check({ ferret, pid, scope, slice, scopeFor: each => agentScopeName(ferret, each) });
      if (outcome.kind === 'stray') {
        strays.note(ferret, outcome.reason);
        log.warn(strayPaneSentence(await callsign(ferret), outcome.reason), { ferret });
      } else if (outcome.kind === 'not-known') {
        log.warn(`could not tell where the pane of ferret ${await callsign(ferret)} runs: ${outcome.reason}`, {
          ferret,
        });
      } else if (outcome.kind === 'moved') {
        strays.clear(ferret);
        log.info(
          `the pane of ferret ${await callsign(ferret)} was moved out of its group by tmux; put back in ${outcome.scope}`,
          { ferret },
        );
        if (outcome.left !== undefined) {
          strays.noteOutside(ferret, outcome.left.programs);
          log.warn(`ferret ${await callsign(ferret)}: ${outcome.left.line}`, { ferret });
        }
        return outcome.scope;
      } else strays.clear(ferret);
    } catch {
      // Whatever escaped must not touch a start that already succeeded.
    }
    return undefined;
  };

  /** The doctor's `tmux-scope` row: the latest look at the terminal server and the panes tmux took out of their groups; asked of nothing. */
  const scopeDoctor = async (): Promise<TmuxScopeFinding | undefined> => {
    const server = tmuxScopeFinding((await serverPlacement)?.latest());
    // A ferret that does not run any more says nothing: only a start clears a stray, and a stopped ferret never starts by itself.
    const running = await runningStrays(strays.list(), async ferret => {
      const state = (await deps.ferrets.get(ferret as FerretId))?.state;
      return state !== undefined && state !== 'stopped';
    });
    const named = new Map<string, string>();
    for (const each of running) named.set(each.ferret, await callsign(each.ferret));
    const stray = strayPaneFinding(running, ferret => named.get(ferret) ?? ferret);
    if (stray === undefined) return server;
    return server?.state === 'warn' ? { ...stray, detail: `${server.detail}; ${stray.detail}` } : stray;
  };
  const builtAt = nowMs();
  const memory = async (): Promise<FerretMemoryView> => {
    const { host, watcher } = await built;
    return ferretMemoryView({
      enabled: resolveLimits(await limitsInEffect(), { memoryCeilingBytes: host.memoryCeilingBytes }).enabled,
      platform: host.platform,
      unifiedHierarchy: host.unifiedHierarchy,
      kept: watcher.memoryNow(),
      watchedMs: nowMs() - builtAt,
      nowMs: nowMs(),
    });
  };
  return {
    guardPane,
    scopeDoctor,
    memory,
    memoryBudgetBytes: async () => (await measured).memoryCeilingBytes,
    routes: {
      ...processRoutes(processes, deps.ferrets),
      ...consoleInputRoutes(console, deps.ferrets),
      ...attachRoutes(attach, deps.ferrets),
      ...limitsRoutes(
        {
          view: async mayRead => {
            const view = await (await built).service.view(mayRead);
            const outside = await strays.outside(async pid => (await paneProcesses.identity(pid))?.start, mayRead);
            const warnings = [...view.warnings];
            for (const each of outside) warnings.push(outsideSentence(await callsign(each.ferret), each.programs));
            if (deps.limits === undefined)
              warnings.push('Ferrets does not provide effective limits; using built-in defaults.');
            return { ...view, warnings };
          },
        },
        deps.ferrets,
      ),
    },
    limits: {
      command: async (ferret, command, kind) => await (await built).planner.command(ferret, command, kind),
      browserCommand: async command => await (await built).planner.browserCommand(command),
      personCommand: async command => await (await built).planner.personCommand(command),
      voice: async () => await (await built).planner.voice(),
      voiceRoom: async voicePid => await (await built).room.read(voicePid),
    },
    look,
  };
}
