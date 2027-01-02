import { handOfTerminal } from './lib/terminal/hand.ts';
/**
 * Terminals' daemon half (§2.3): ferrets' terminals to drive, the owner's viewer on them, the default place ferrets
 * run (`runners:tmux`), and the guarded write the Vault types an owner's value through (`input.targets:terminal`).
 *
 * `build` composes today's `bin/modules/terminal.ts`, the terminal half of `lib/agent-tools/service.ts` and the
 * processes / console / attach / limits composition (`processes.ts`) over the kernel's ports:
 *
 * - EVERY ACT GOES THROUGH `kernel.act(targetRef('terminal', <tmux pane id>), op, fn)` (§4.7): reads, waits and the
 *   viewer's frames (`read`/`wait`/`stream`), keys, open and close (Acks). The pane id is what the Vault sees in a
 *   card's facts (`paneProof.paneId`), so its holds and these acts name one target.
 * - EVERY READ OF PANE TEXT IS MASKED INSIDE ONE `kernel.redaction.read` (§7.3) — the wait predicate included (I103).
 * - `terminal_ask_owner` and `terminal_request_input` are not acts: they raise through the control store and Vault.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { ferretOf } from '@ferretry/core-gate/contract';
import { type FerretsApi, terminalNameOf } from '@ferretry/core-ferrets/contract';
import {
  type InputFieldValue,
  InputFieldRaiseSchema,
  InputRaiseSchema,
  type InputTarget,
  type InputTargetAdapter,
  type InputTargetFacts,
  type InputTargetField,
  PHONE_APPROVAL_UNAVAILABLE,
  PhoneApprovalAskSchema,
  type TypeOptions,
  targetRef,
} from '@ferretry/core-vault/contract';
import {
  agentControlRefusal,
  ApiError,
  type CallContext,
  type RouteHandler,
  type FerretId,
  type KernelPorts,
} from '@ferretry/kernel/contract';
import { type DaemonContext, implementDaemon, serveEndpoints, type ToolResult } from '@ferretry/kernel/manifest';
import type { RedactionScope } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';
import { err, instantFromEpochMs, milliseconds, ok } from '@ferretry/std';
import { z } from 'zod';
import {
  type JobView,
  SurfaceNameSchema,
  TERMINAL_MAX_GLOBAL,
  TERMINAL_MAX_PER_SESSION,
  TerminalAskOwnerInputSchema,
  TerminalChanged,
  TerminalCloseInputSchema,
  TerminalListInputSchema,
  TerminalOpenInputSchema,
  TerminalReadInputSchema,
  type TerminalsApi,
  TerminalSendInputSchema,
  type TerminalsConfig,
  TerminalWaitInputSchema,
} from '../contract/index.ts';
import manifest, { HeldPipeFolders, JobAttachments, JobFiles } from '../manifest.ts';
import { WorktreeGuard } from './lib/terminal/worktree-guard.ts';
import { maskedInk, maskedText } from './lib/terminal/redacted-capture.ts';
import {
  hostPlatform,
  hostRuntimeDirectory,
  hostUserId,
  readText,
  realpath,
  signalProcess,
  stat,
} from './adapters/host/fs.ts';
import { KEPT_TOOLS_EVERY_MS, KeptTools } from './adapters/terminal/kept-tools.ts';
import { ExecutableCodePrograms } from './adapters/system/executable-code-programs.ts';
import { KernelProgramProof } from './adapters/system/kernel-program-proof.ts';
import {
  EndedPanes,
  endedFerretOf,
  FerretTerminalOwnerDirectory,
  ManagedTerminalService,
  programRunner,
  pruneEndedPanes,
  RedactingTerminalStreamService,
  type StreamAct,
  StateSurfaceEvents,
  StateTerminalPanes,
  type TerminalsStateFile,
  systemLoginShell,
  TerminalRuntimeError,
  TerminalServiceError,
  TerminalStreamBridge,
  type TerminalStreamScheduler,
  TmuxTerminalRuntime,
} from './adapters/terminal/index.ts';
import { ControlModeTmuxProcess, type ControlChild } from './adapters/tmux/control-tmux-process.ts';
import { KernelTmuxProcess, TMUX_PROGRAM } from './adapters/tmux/kernel-tmux-process.ts';
import { tmuxUnavailableOn } from './adapters/tmux/tmux-unavailable.ts';
import { ServerScopedTmuxProcess } from './adapters/tmux/server-scoped-tmux-process.ts';
import { TmuxServerScopeSlot } from './lib/cgroups/tmux-server.ts';
import { TmuxRunner, ferretTmuxSession } from './adapters/tmux/tmux-runner.ts';
import { ConsoleWatch, TypingHold } from './lib/session/console/index.ts';
import { paneProcessHost } from './adapters/tmux/pane-process-host.ts';
import { tmuxAvailabilityDoctor } from './adapters/tmux/tmux-availability-check.ts';
import { RealHarnessLaunchGuard } from './adapters/tmux/harness-launch-guard.ts';
import { boundedSpawn } from './adapters/tmux/bounded.ts';
import { IDENTITY_SCRUB_TIMEOUT_MS, forgetFerretIdentity } from './adapters/tmux/forget-ferret-identity.ts';
import {
  releaseReader,
  tmuxReleaseDoctor,
  tmuxReleaseSelftest,
  tmuxSocketIn,
} from './adapters/tmux/tmux-release-checks.ts';
import { SurfaceControl } from './lib/agent-tools/control.ts';
import {
  type AgentToolResult,
  INPUT_SINGLE_FIELD_ID,
  isAgentToolError,
  TOOL_REFUSAL_STATUS,
  type TerminalToolCall,
  TerminalToolService,
} from './lib/agent-tools/service.ts';
import type { AgentToolCaller } from './lib/agent-tools/types.ts';
import type { CodeProgramPort, ProgramProofPort } from './lib/inputs/ports.ts';
import { type ProgramRunner, SttyTerminalModes, type TerminalModes } from './lib/inputs/terminal-modes.ts';
import { TmuxInputTarget } from './lib/inputs/terminal-target.ts';
import { type SurfaceController, TerminalsEndpoints } from '../contract/index.ts';
import {
  openerCredential,
  type TerminalSubsystem,
  terminalRouteHandlers,
  terminalStreamAccept,
} from './lib/runtime/mounts/terminals.ts';
import { TerminalMountError } from './lib/runtime/mounts/refusals.ts';
import { rowsOf } from './lib/runtime/mounts/rows.ts';
import { decideTerminalOpener } from './lib/terminal/ownership.ts';
import { personsAct, typedByFerret } from './lib/terminal/typed-by.ts';
import { ClosedNotices } from './lib/terminal/closed-notice.ts';
import type { TerminalRuntimePort } from './lib/terminal/contracts.ts';
import type { TmuxCommandPort } from './lib/tmux/contracts.ts';
import { TerminalsReferenceMenu } from './lib/reference-menu.ts';
import { snapshotRoute } from './lib/runtime/mounts/session-snapshot.ts';
import { jobRouteHandlers, type JobSubsystem } from './lib/runtime/mounts/jobs.ts';
import { JobService, JobServiceError } from './adapters/jobs/job-service.ts';
import { executableIdentityOf, trustedExecutables } from './adapters/jobs/executable-identity.ts';
import { harnessAncestor } from './adapters/jobs/harness-ancestry.ts';
import type { JobKeeperSource } from '@ferretry/core-ferrets/contract';
import { forgetDeletedFerrets, keptInTerminalsFile } from './adapters/terminal/deleted-ferrets.ts';
import { HeldFiles } from './adapters/held-pipes/files.ts';
import { HostProcessProof } from './adapters/held-pipes/process-proof.ts';
import { processIncarnationFor } from './adapters/session/processes/process-incarnation.ts';
import { HeldPipes } from './adapters/held-pipes/service.ts';
import { TmuxServerLauncher } from './adapters/tmux/server-launch.ts';
import { StateJobFiles } from './adapters/jobs/job-files.ts';
import { JobRuntimeError, TmuxJobRuntime } from './adapters/jobs/tmux-job-runtime.ts';
import { openEnvironment } from './lib/terminal/every-terminal-environment.ts';
import { ownKillPath } from './lib/terminal/own-kill-path.ts';
import { EMPTY_ATTACHMENTS } from './lib/jobs/attachments.ts';
import type { AttachmentStore, JobFilesPort, JobRuntimePort } from './lib/jobs/contracts.ts';
import { buildProcesses, type ProcessHostReads, type RunnerPane } from './processes.ts';
import { LimitsPlacement } from './adapters/cgroups/index.ts';
import { CALL_METER_WORKER_URL, startCallMeter } from './adapters/call-meter/client.ts';

/** Today's idle timeout: a terminal nobody touched for an hour is closed. */
const TERMINAL_IDLE_TIMEOUT_MS = 60 * 60_000;
/** How often finished ferrets' terminals are swept (J-0088). */
const CLOSE_FINISHED_EVERY_MS = 5 * 60_000;
/** How often finished jobs past the retention window are deleted. */
const JOB_RETENTION_EVERY_MS = 10 * 60_000;
/** How often what is kept of deleted ferrets is looked for. */
const DELETED_FERRETS_EVERY_MS = 10 * 60_000;
/** How often attachments whose harness died are asked to detach. */
const JOB_ORPHAN_EVERY_MS = 15_000;
/** How long after a job ended its attachment is left to report it before the backstop treats it as unattended. */
const JOB_BACKSTOP_GRACE_MS = 10_000;
/** The scrollback lines a live snapshot asks tmux for: the most a terminal keeps (D: `history-limit` 5000 in tmux-terminal-runtime), so a pane with more history is read from its tail, not whole. */
const SNAPSHOT_HISTORY_LINES = 5_000;
/** The CLI's binary name, as `packages/cli/package.json` declares it (the two-name model). */
const BINARY_NAME = 'fy';
/** A name of which a person would see nothing: blanks, signs that are drawn as nothing, and the one that is cut off for tmux. */
const NOTHING_TO_SEE = /^[\s;\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]*$/u;

type TerminalsManifest = typeof manifest;

/** Seams a test replaces; the daemon builds them from the kernel's ports. */
export interface TerminalsOverrides {
  /** The tmux server's command port (the daemon: control mode over `tmux -S <state>/tmux.sock`). */
  readonly tmux?: TmuxCommandPort;
  /** That server's socket, absolute. */
  readonly socketPath?: string;
  /** The terminals' runtime (the daemon: `TmuxTerminalRuntime` over `tmux`). */
  readonly runtime?: TerminalRuntimePort;
  readonly realPath?: (path: string) => Promise<string>;
  /** What the guarded write asks of the host (the daemon: tmux above, `ps`/`stty` via kernel.spawn, the kernel's proofs). */
  readonly inputs?: {
    readonly tmux?: TmuxCommandPort;
    readonly run?: ProgramRunner;
    readonly modes?: TerminalModes;
    readonly programs?: CodeProgramPort;
    readonly proofs?: ProgramProofPort;
  };
  /** The host reads behind the pane proof and the Warden's looks (the daemon: `/proc` or `ps`, per platform). */
  readonly processHost?: ProcessHostReads;
  /** The job keeper's files and tmux sessions (the daemon: the state tree and `TmuxJobRuntime` over `tmux`). */
  readonly jobs?: {
    readonly files?: JobFilesPort;
    readonly runtime?: JobRuntimePort;
    /** The identities of the `fy` executable the daemon trusts as an attachment (the daemon: beside its own executable and on its PATH). */
    readonly trustedExecutables?: () => Promise<readonly string[]>;
  };
}

/**
 * Where tmux's socket lives: the manifest's opaque `tmux.sock`, in Terminals' own state folder ({@link tmuxSocketIn},
 * the one place its path is built). There is no kernel port that names a state file's path (an opaque file is tmux's,
 * not ours), so the folder is the `downloads` root's parent: the kernel keeps every internal root in the plugin's
 * state folder (`pluginStateFolder`, `<home>/state/terminals/downloads`), the same folder `fyd --check` hands the
 * selftest as `stateDir`. A declared gap.
 */
export function stateSocketPath(kernel: Pick<KernelPorts, 'roots'>): string {
  const resolved = kernel.roots.root('downloads').resolve('.');
  if (!resolved.ok) throw new Error('terminals: the state folder could not be located for the tmux socket');
  const downloads = resolved.value.replace(/\/\.?$/u, '');
  return tmuxSocketIn(downloads.slice(0, downloads.lastIndexOf('/')));
}

/** The kernel's long-lived child, as a control client's transport. */
function controlChild(kernel: KernelPorts, argv: readonly string[]): ControlChild {
  const [, ...args] = argv;
  const child = kernel.spawn.start(TMUX_PROGRAM, args);
  return {
    stdin: { write: text => child.write(text), flush: () => undefined },
    stdout: child.stdout as unknown as AsyncIterable<Uint8Array>,
    exited: child.exited,
    kill: signal => child.kill(signal),
  };
}

const hex12 = (): string => crypto.randomUUID().replaceAll('-', '').slice(0, 12);

function terminalsConfig(kernel: KernelPorts): TerminalsConfig {
  const [def] = manifest.data.config;
  const file = def === undefined ? undefined : (kernel.config.file(def as never) as TerminalsConfig | undefined);
  return file ?? { perFerret: TERMINAL_MAX_PER_SESSION, global: TERMINAL_MAX_GLOBAL };
}

/**
 * The configured terminal environment as it is NOW (no cached copy). The kernel keeps the LAST GOOD file in effect when a
 * later one is invalid, so that environment stays; only a file never accepted (or one that cannot be read) gives none,
 * and terminals still open, with no extra environment.
 */
function liveTerminalEnvironment(kernel: KernelPorts): Readonly<Record<string, string>> {
  try {
    return terminalsConfig(kernel).environment ?? {};
  } catch {
    return {};
  }
}

/** Who took a terminal over, from Gate's standing: a paired device by its holder, else somebody at this machine. */
function controllerOf(call: CallContext): SurfaceController {
  const credential = call.credential;
  return credential?.tokenClass === 'device' ? { by: 'human', deviceId: credential.principal.holder } : { by: 'local' };
}

/** A tool's answer as lines: what happened, what is open, then whatever it read (today's `renderToolResult`). */
export function renderToolResult(result: AgentToolResult): string {
  const lines = [result.summary];
  for (const surface of result.surfaces ?? []) lines.push(`  ${surface.name ?? surface.id}  ${surface.title}`);
  if (result.output !== undefined && result.output !== '') lines.push(result.output);
  return lines.join('\n');
}

/** `terminal_request_input push:true` ("Approve on your phone"): the terminal and hints only; Accounts owns the approval. */
const TerminalPushApprovalInputSchema = PhoneApprovalAskSchema.omit({ target: true }).extend({
  push: z.literal(true),
  name: z.string().min(1).max(80),
});

/**
 * `terminal_request_input`'s card of one value, in the VAULT'S words: the owner's page reads the request by that schema and drops one it cannot read,
 * so a word of our own here is a box that never shows and a ferret that waits for ever.
 */
const { target: _target, fields: _fields, factor: _factor, source: _source, ...VaultRaise } = InputRaiseSchema.shape;
const TerminalValueInputSchema = z.strictObject({
  ...VaultRaise,
  name: z.string().min(1).max(80),
  sensitivity: InputFieldRaiseSchema.shape.sensitivity,
  label: InputFieldRaiseSchema.shape.label,
  push: z.literal(false).optional(),
});

/** `terminal_request_input`: a push approval, or a card of one value. */
const TerminalRequestInputSchema = z.union([TerminalPushApprovalInputSchema, TerminalValueInputSchema]);

/** Each tool's call, parsed by the schema the manifest declares for it. */
function parseToolCall(tool: string, input: unknown): TerminalToolCall | string {
  const parsed = (schema: z.ZodType, build: (value: never) => TerminalToolCall): TerminalToolCall | string => {
    const result = schema.safeParse(input ?? {});
    if (!result.success) {
      const [issue] = result.error.issues;
      return issue === undefined
        ? 'the call is not valid'
        : `${issue.path.length === 0 ? '' : `${issue.path.join('.')}: `}${issue.message}`;
    }
    return build(result.data as never);
  };
  switch (tool) {
    case 'terminal_list':
      return parsed(TerminalListInputSchema, () => ({ tool: 'terminal.list' }));
    case 'terminal_open':
      return parsed(
        TerminalOpenInputSchema,
        (value: object) => ({ tool: 'terminal.open', ...value }) as TerminalToolCall,
      );
    case 'terminal_send':
      return parsed(
        TerminalSendInputSchema,
        (value: object) => ({ tool: 'terminal.send', ...value }) as TerminalToolCall,
      );
    case 'terminal_read':
      return parsed(
        TerminalReadInputSchema,
        (value: object) => ({ tool: 'terminal.read', ...value }) as TerminalToolCall,
      );
    case 'terminal_wait':
      return parsed(
        TerminalWaitInputSchema,
        (value: object) => ({ tool: 'terminal.wait', ...value }) as TerminalToolCall,
      );
    case 'terminal_close':
      return parsed(
        TerminalCloseInputSchema,
        (value: object) => ({ tool: 'terminal.close', ...value }) as TerminalToolCall,
      );
    case 'terminal_ask_owner':
      return parsed(
        TerminalAskOwnerInputSchema,
        (value: object) => ({ tool: 'terminal.ask_owner', ...value }) as TerminalToolCall,
      );
    case 'terminal_request_input':
      return parsed(TerminalRequestInputSchema, (value: z.infer<typeof TerminalRequestInputSchema>) => {
        if (value.push === true) {
          const { name, push: _approval, ...ask } = value;
          return { tool: 'terminal.request_push', name, ask } as unknown as TerminalToolCall;
        }
        const { name, label, push: _push, ...rest } = value;
        const raise = {
          ...rest,
          ...(label === undefined
            ? { sensitivity: rest.sensitivity }
            : {
                sensitivity: undefined,
                fields: [{ id: INPUT_SINGLE_FIELD_ID, label, sensitivity: rest.sensitivity }],
              }),
        };
        return { tool: 'terminal.request_input', name, raise } as unknown as TerminalToolCall;
      });
    default:
      return `${tool} is not a terminal tool`;
  }
}

export function buildTerminals(ctx: DaemonContext<TerminalsManifest>, overrides: TerminalsOverrides = {}) {
  const { kernel } = ctx;
  const ferrets: FerretsApi = ctx.needs.ferrets;
  const log = kernel.log.child('terminals');
  const nowMs = (): number => kernel.clock.nowMs();

  // ─── the tmux server ────────────────────────────────────────────────────────────────────────────────────────────
  const socketPath = overrides.socketPath ?? stateSocketPath(kernel);
  // The server's own scope: every command that can start the server asks this slot first (`ServerScopedTmuxProcess`), and
  // the process side binds the guard into it once the host's facts are measured.
  const serverScope = new TmuxServerScopeSlot();
  const plainTmux = overrides.tmux ?? new KernelTmuxProcess(kernel.spawn, socketPath);
  const tmux: TmuxCommandPort =
    (overrides.tmux === undefined ? undefined : new ServerScopedTmuxProcess(overrides.tmux, serverScope)) ??
    (() => {
      const spawned = new ServerScopedTmuxProcess(plainTmux, serverScope);
      const control = new ControlModeTmuxProcess(TMUX_PROGRAM, socketPath, spawned, {
        nowMs,
        after: (ms, fn) => kernel.clock.after(milliseconds(ms), fn),
        spawn: argv => controlChild(kernel, argv),
      });
      kernel.lifecycle.onStop(() => control.close());
      return control;
    })();

  const [, stateFile] = manifest.data.state;
  const terminalsState: TerminalsStateFile = stateFile;
  // The ferrets whose pane ended: one ledger for the panes and the events of the one file, so a late event never undoes an end.
  const endedPanes = new EndedPanes();
  const panes = new StateTerminalPanes(kernel.state, terminalsState, endedPanes);
  // A daemon a test booted (the kernel's launch guard is armed) never limits: the machine has ONE fleet slice, and a
  // test daemon that configured, read or placed ferrets in it would act on the real daemon's ferrets (2026-11-24 outage).
  const testDaemon = kernel.hostFacts.launchGuard().active;
  const effectiveLimits = testDaemon
    ? async (): Promise<{ readonly enabled: false }> => ({ enabled: false })
    : ferrets.effectiveLimits?.bind(ferrets);
  // ONE hold for the daemon: the Console's keys stamp it, the runner's pane look reads it (the draft guard's `typing`).
  const typing = new TypingHold(nowMs);
  // ...and the Console's polling lease: a live read of a ferret's pane is the only trace an open Console leaves.
  const consoleWatch = new ConsoleWatch(nowMs);
  /** `FY_HOME`, as this daemon owns it. */
  const stateHome = socketPath.slice(0, socketPath.lastIndexOf('/state/'));
  const processes = buildProcesses({
    kernel,
    tmux,
    plainTmux,
    serverScope,
    socketPath,
    typing,
    watch: consoleWatch,
    ferrets,
    ...(effectiveLimits === undefined ? {} : { limits: effectiveLimits }),
    paneOf: async ferret => await panes.of(ferret),
    ...(overrides.processHost === undefined ? {} : { host: overrides.processHost }),
    refusedOutputRoots: [stateHome],
    binaryName: BINARY_NAME,
  });

  // ─── terminals ──────────────────────────────────────────────────────────────────────────────────────────────────
  const loginShell = systemLoginShell(
    async () => undefined,
    kernel.spawn,
    message => log.warn(message),
  );
  const config = terminalsConfig(kernel);
  /** The machine proxy's environment for what an agent opens (Proxies' port; unbound, or switch off, adds nothing). */
  const agentEnvironment = async (): Promise<Readonly<Record<string, string>>> =>
    (await ctx.uses.proxies.current()?.ferretEnvironment()) ?? {};
  /** Ferretry's own `pkill` and `killall` first on the `PATH` of what an AGENT opens: Ferrets owns the files and names the folder. */
  const agentOwnKill = ownKillPath(
    async () => await ferrets.ownKillFolder?.(),
    () => kernel.hostFacts.launchGuard().searchPath,
    message => log.warn(message),
  );
  /**
   * When the proxy environment cannot be built the open is refused, and the refusal says why in a sentence the agent (and the
   * app) reads: a bare forwarder error would reach the agent as "The tool failed.". `refuse` picks the error taxonomy
   * the route already translates (terminal or job).
   */
  const refusedAround =
    (what: string, refuse: (message: string) => Error) => async (): Promise<Readonly<Record<string, string>>> => {
      try {
        return await agentEnvironment();
      } catch (error) {
        const reason = error instanceof Error && error.message !== '' ? ` (${error.message})` : '';
        throw refuse(
          `The machine proxy is on but its forwarder is not running${reason}, so this ${what} was not opened. The owner can check Settings › Proxies.`,
        );
      }
    };
  /**
   * What EVERY terminal and job opens with, whoever opened it: `terminals.yaml`'s environment and the secrets marked "In every
   * terminal", the latter opened by the Vault for this one open (`everyTerminalEnvironment`: Terminals alone is handed it).
   * Scope is the machine's: a marked secret reaches every terminal of every project and ferret.
   */
  const openEnvironmentFor = (what: 'terminal' | 'job', refuse: (message: string) => Error) => async () =>
    await openEnvironment(
      liveTerminalEnvironment(kernel),
      ctx.needs.vault.everyTerminalEnvironment?.bind(ctx.needs.vault),
      what,
      refuse,
    );
  const runtime: TerminalRuntimePort =
    overrides.runtime ??
    new TmuxTerminalRuntime(
      tmux,
      nowMs,
      loginShell,
      processes.limits,
      openEnvironmentFor('terminal', message => new TerminalRuntimeError(message)),
      refusedAround('terminal', message => new TerminalRuntimeError(message)),
      undefined,
      agentOwnKill,
      (owner, id) => terminalNameOf({ daemon: kernel.identity.daemonId, owner, id, job: false }),
    );
  // Who holds each terminal (takeovers, driving markers): built first, because the service asks it who is in a terminal.
  const surfaceEvents = new StateSurfaceEvents(kernel.state, terminalsState, endedPanes);
  const control = new SurfaceControl(surfaceEvents, { now: nowMs });
  const worktrees = new WorktreeGuard(overrides.realPath ?? realpath);
  const service = new ManagedTerminalService(
    runtime,
    {
      resolve: async reference => {
        const ferret = await ferrets.get(reference as FerretId).catch(() => undefined);
        return ferret?.folder === undefined ? undefined : { id: ferret.id, cwd: ferret.folder };
      },
    },
    { now: nowMs },
    { next: hex12 },
    {
      worktrees,
      maximumPerSession: config.perFerret,
      maximumGlobal: config.global,
      idleTimeoutMs: TERMINAL_IDLE_TIMEOUT_MS,
      isDirectory: async path => {
        try {
          return (await stat(path)).isDirectory();
        } catch {
          return false;
        }
      },
      owners: new FerretTerminalOwnerDirectory(ferrets),
      // A ferret whose driving marker is up on a terminal is using it: by terminal id, under the name the marker shows.
      driving: async ownerId =>
        new Map(
          (await control.view(ownerId, 'terminal')).driving.map(marker => [
            marker.id,
            marker.agentName ?? marker.agentSessionId,
          ]),
        ),
      // A terminal that ended (closed, reclaimed, or its shell exited): a wake-up; the list is the truth.
      onEnded: (ownerId, terminalId) =>
        kernel.events.publish(TerminalChanged, { ferret: ownerId, terminal: terminalId, change: 'closed' }),
      // Today's `terminal.closed` audit record has no audit port in 5.0 yet: the daemon log says it (counts only).
      onClosed: async (holder, trigger) =>
        log.info('terminals closed', { ferret: holder.sessionId, count: holder.count, status: holder.status, trigger }),
    },
  );
  const translate = (error: unknown): never => {
    if (error instanceof TerminalServiceError) throw new TerminalMountError(error.code, error.message);
    if (error instanceof TerminalRuntimeError) throw new TerminalMountError('upstream_failed', error.message);
    throw error;
  };

  // ─── holds: what an act is keyed by, and the generation each terminal's holds are at ────────────────────────────
  /**
   * An act on a terminal is keyed by its tmux pane id — what the Vault sees in a card's facts (`paneProof.paneId`) —
   * and by the terminal id only where tmux named no pane. Looked up before every act, so a key is never stale.
   */
  const paneKeys = new Map<string, string>();
  const keyOf = async (terminalId: string): Promise<string> => {
    const record = (await runtime.list().catch(() => [])).find(entry => entry.id === terminalId);
    const key = record?.paneId ?? terminalId;
    paneKeys.set(terminalId, key);
    return key;
  };
  const generations = new Map<string, number>();
  const generation = (_ferret: string, terminalId: string): number =>
    generations.get(paneKeys.get(terminalId) ?? terminalId) ?? 0;
  const terminalTarget = async (terminalId: string) => targetRef('terminal', await keyOf(terminalId));
  const streamAct: StreamAct = async (_ferret, terminalId, read, capture) => {
    let shown: Awaited<ReturnType<typeof read>> | undefined;
    const answer = await kernel.act(await terminalTarget(terminalId), 'stream', async () => {
      await capture();
      shown = await kernel.redaction.read(scope => read(scope));
      return { kind: 'content' };
    });
    return answer.ok && shown !== undefined ? { shown } : { held: true };
  };
  const scheduler: TerminalStreamScheduler = {
    schedule: (callback, ms) => ({ cancel: kernel.clock.after(milliseconds(ms), callback) }),
  };
  /** A viewer's keystrokes are an act too: a hold that refuses the viewer's keys drops them, never half-types them. */
  const viewerService = {
    write: async (ferret: string, terminalId: string, bytes: Uint8Array): Promise<void> => {
      await kernel.act(await terminalTarget(terminalId), 'keys', async () => {
        await service.write(ferret, terminalId, bytes);
        return { status: 'done' };
      });
    },
    resize: async (ferret: string, terminalId: string, cols: number, rows: number) =>
      await service.resize(ferret, terminalId, cols, rows),
    capture: async (ferret: string, terminalId: string, historyLines: number) =>
      await service.capture(ferret, terminalId, historyLines),
    ended: async (ferret: string, terminalId: string) => await service.ended(ferret, terminalId),
  };

  /** "The owner closed your terminal": the one notice a ferret gets when the owner closes a terminal it opened (never revives a stopped one). */
  const closedNotices = new ClosedNotices({
    terminal: async (ferret, terminalId) => await service.get(ferret, terminalId),
    live: async ferret => (await ferrets.get(ferret as FerretId))?.state !== 'stopped',
    tell: async (ferret, sendId, message) => {
      const sent = await ctx.uses.conversation
        .current()
        ?.send(ferret as FerretId, { kind: 'terminals' }, { message, sendId, label: 'fyi' });
      if (sent?.ok === false) throw new Error(sent.error.message);
    },
  });

  const subsystem: TerminalSubsystem = {
    holders: async () => await service.holders().catch(translate),
    closeFinished: async trigger => await service.closeFinished(trigger).catch(translate),
    list: async ferret => await service.list(ferret).catch(translate),
    create: async (ferret, input, openedBy) => {
      const created = await service
        .create(ferret, {
          title: input.title,
          cols: input.cols,
          rows: input.rows,
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.folder === undefined ? {} : { folder: input.folder }),
          ...(openedBy === undefined ? {} : { openedBy }),
        })
        .catch(translate);
      // The ONE place a terminal is made (the route for a person or the CLI, the agent tool for a ferret): a chat that names this
      // shell learns of it from here, never by guessing from a list it read before. A wake-up; the list is the truth.
      kernel.events.publish(TerminalChanged, { ferret, terminal: created.id, change: 'opened' });
      return created;
    },
    get: async (ferret, terminalId) => await service.get(ferret, terminalId).catch(translate),
    rename: async (ferret, terminalId, title) => await service.rename(ferret, terminalId, title).catch(translate),
    close: async (ferret, terminalId, closedBy) =>
      await closedNotices.closing(ferret, terminalId, closedBy, async () => {
        await service.close(ferret, terminalId).catch(translate);
      }),
    write: async (ferret, terminalId, bytes) => await service.write(ferret, terminalId, bytes).catch(translate),
    text: async (ferret, terminalId, lines) => await service.text(ferret, terminalId, lines).catch(translate),
    foreground: async (ferret, terminalId) => await service.foreground(ferret, terminalId).catch(translate),
    stream: async (ferret, terminalId, downstream) =>
      new TerminalStreamBridge(
        new RedactingTerminalStreamService(viewerService, streamAct, generation),
        ferret,
        terminalId,
        downstream,
        scheduler,
        await service.attachViewer(ferret, terminalId),
      ),
  };

  /** A ferret's terminal by its name or id, as it stands in tmux now. */
  const recordOf = async (ferret: string, key: string) =>
    (await runtime.list()).find(record => record.ownerId === ferret && (record.name === key || record.id === key));

  // ─── the terminal tools ─────────────────────────────────────────────────────────────────────────────────────────
  const tools = new TerminalToolService({
    terminals: subsystem,
    control,
    act: async (terminalId, op, fn) => await kernel.act(await terminalTarget(terminalId), op, async () => await fn()),
    read: async fn => await kernel.redaction.read(fn),
    clock: { now: nowMs },
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    raiseInput: async (ferret, raise) => {
      const vault = ctx.needs.vault;
      const key = raise.target.kind === 'terminal' ? raise.target.key : undefined;
      const on = key === undefined ? undefined : (await recordOf(ferret, key))?.on;
      if (on !== undefined)
        return err(
          `This terminal stands on ${on}, and a value the owner types for you here does not go to another computer. Ask the owner to type it into the terminal themselves: terminal_ask_owner.`,
        );
      return await vault.raiseInput(ferret as FerretId, raise);
    },
    // Absent when the Vault offers none (it hands the raise to the plugins it names): the tool then says so.
    raisePhoneApproval: async (ferret, ask) => {
      const raise = ctx.needs.vault.raisePhoneApproval;
      return raise === undefined ? err(PHONE_APPROVAL_UNAVAILABLE) : await raise(ferret as FerretId, ask);
    },
  });

  const agentCaller = async (ferret: string): Promise<AgentToolCaller> => {
    const name = (await ferrets.get(ferret as FerretId).catch(() => undefined))?.name;
    return { kind: 'agent', sessionId: ferret, ...(name === undefined ? {} : { name }) };
  };
  const callerOf = async (call: CallContext): Promise<AgentToolCaller | undefined> => {
    const ferret = ferretOf(call);
    return ferret === undefined ? undefined : await agentCaller(ferret);
  };
  /**
   * "What agents may control › Terminals", asked of core's `AgentControlPort` for the calling ferret on every terminal tool
   * (today's `switchOf`: every `terminal.*` tool). Fails closed: unbound (Ferrets not serving), a lookup or reader that
   * throws, or any answer but a plain `true` refuses. A person's route is not asked, as today.
   */
  const terminalsOn = async (ferret: FerretId): Promise<boolean> => {
    try {
      const reader = ctx.uses.agentControl.current();
      return reader !== undefined && (await reader.allows(ferret, 'terminal')) === true;
    } catch {
      return false;
    }
  };
  const tool =
    (name: string) =>
    async (call: CallContext, input: unknown): Promise<ToolResult> => {
      const caller = await callerOf(call);
      if (caller === undefined)
        return { text: "Terminal tools are a ferret's: no ferret made this call.", isError: true };
      // Today's `forbidden` and `controlRefusal('terminal')` (rebuild-ref agent-tools/service.ts:436-437, policy.ts:96-101).
      if (!(await terminalsOn(caller.sessionId as FerretId)))
        return { text: agentControlRefusal('terminal'), isError: true };
      const parsed = parseToolCall(name, input);
      if (typeof parsed === 'string') return { text: parsed, isError: true };
      try {
        const result = await tools.call(caller, parsed);
        return { text: renderToolResult(result), data: JSON.parse(JSON.stringify(result)) };
      } catch (error) {
        if (isAgentToolError(error)) return { text: error.message, isError: true };
        throw error;
      }
    };

  // ─── the guarded write (`input.targets:terminal`) ───────────────────────────────────────────────────────────────
  const run = overrides.inputs?.run ?? programRunner(kernel.spawn);
  const located = async (ferret: string, key: string) => {
    // A ferret this daemon does not hold has no terminal to type into: that is `target_gone`, never a throw.
    const { terminals } = await service.list(ferret).catch(() => ({ terminals: [] as const }));
    return terminals.find(terminal => terminal.name === key || terminal.id === key);
  };
  const target = new TmuxInputTarget(
    overrides.inputs?.tmux ?? tmux,
    { locate: recordOf },
    overrides.inputs?.modes ?? new SttyTerminalModes(hostPlatform, run),
    run,
    // An echo-off code prompt stays a code only from a code program this account cannot replace (never the ps name).
    overrides.inputs?.programs ?? ExecutableCodePrograms.forPlatform(hostPlatform, hostUserId),
    // Who can read the TTY, proved by the kernel for EVERY process of the foreground group, never by the name ps shows.
    overrides.inputs?.proofs ?? KernelProgramProof.forPlatform(hostPlatform, run, hostUserId, kernel.paths.home()),
  );
  const inputTarget: InputTargetAdapter = {
    masking: 'cells',
    observe: async (ferret, at: InputTarget, _fields: readonly InputTargetField[]) => await target.observe(ferret, at),
    screen: async (ferret, key, surfaces) => await target.screen(ferret, key, surfaces),
    type: async (
      ferret,
      at: InputTarget,
      values: readonly InputFieldValue[],
      submit: boolean,
      expected: InputTargetFacts,
      options?: TypeOptions,
    ) => {
      // One prompt, so one value (today's router rule); anything else is not a terminal's to type.
      const [value] = values;
      if (value === undefined || values.length !== 1) return 'target_gone';
      const terminal = await located(ferret, at.key);
      if (terminal === undefined) return 'target_gone';
      let typed: Awaited<ReturnType<typeof target.type>> = 'target_gone';
      const acted = await kernel.act(await terminalTarget(terminal.id), 'keys', async () => {
        typed = await target.type(ferret, at, value.text, submit, expected, options);
        return { status: 'done' };
      });
      return acted.ok ? typed : 'target_gone';
    },
  };

  // ─── the runner ─────────────────────────────────────────────────────────────────────────────────────────────────
  const incarnation = processIncarnationFor(hostPlatform, kernel.spawn);
  /**
   * The pane each ferret runs in, as the runner started or adopted it, registered in `terminals.json` as today's durable
   * pane registration was (Ferrets persists the handle; this keeps the incarnation the proofs need after a restart).
   */
  const remember = async (ferret: string, paneId: string, pid: number | undefined): Promise<void> => {
    // A start or an adoption: this ferret's events count again, whether or not a pane could be registered below.
    endedPanes.revive(ferret);
    if (pid === undefined) return;
    const start = await incarnation.startOf(pid).catch(() => undefined);
    if (start === undefined) return;
    const pane: RunnerPane = { tmuxSession: ferretTmuxSession(ferret), paneId, pid, processStartTicks: start };
    await panes.register(ferret, pane);
  };
  // The kernel decides once whether this daemon is a test's (its test-mode variable, or a scratch home); Terminals never
  // reads the environment. Armed, no launch may reach the owner's real Claude Code or Codex, found on the daemon's PATH
  // as the kernel states it at each launch; a refusal is logged here and answered `real_harness`.
  const launchGuard = kernel.hostFacts.launchGuard().active
    ? new RealHarnessLaunchGuard(
        () => kernel.hostFacts.launchGuard().searchPath,
        undefined,
        // A launch whose handle sets PATH is searched on that PATH, unspent (`permissions.which`).
        async (name, env) => await kernel.paths.whichFor(name, env),
      )
    : undefined;
  // ONE launcher with ONE queue for every pane this daemon starts (a Claude or Codex ferret AND a held agent): tmux's
  // `update-environment` belongs to the whole server and is set and put back inside one launch, so two must never overlap.
  const launcher = new TmuxServerLauncher({
    tmux,
    spawn: kernel.spawn,
    socketPath,
    locate: async name => await kernel.paths.which(name),
  });
  const paneHost = paneProcessHost(kernel.spawn);
  const runner = new TmuxRunner({
    launcher,
    scopes: panes,
    // A stop that ended the session drops the pane and compacts its ring in terminals.json (CORE-1c).
    ended: async ferret => await panes.forget(ferret),
    worktrees,
    tmux,
    typing,
    ...(launchGuard === undefined ? {} : { launchGuard }),
    log,
    spawn: kernel.spawn,
    locate: async name => await kernel.paths.which(name),
    // No tmux, or one too old to run a ferret: said before a start writes anything, never of a ferret that already runs.
    unavailable: tmuxUnavailableOn(kernel, tmux),
    socketPath,
    instantOf: seconds => instantFromEpochMs(seconds * 1_000),
    now: () => kernel.clock.now(),
    wrap: async (ferret, command) => await processes.limits.command(ferret, command),
    guardPane: processes.guardPane,
    // `identify` and `signalDescendant` (c58-37): the pane's root start, and the one proved-descendant signal.
    processes: paneHost,
    // A stop waits on this clock for the session and every process under it to be gone before it says so.
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    remember: async (ferret, running) => await remember(ferret, running.handle, running.pid),
    delivery: {
      act: kernel.act.bind(kernel),
      sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    },
    // Ferrets' turn watch (U4): every look an act on the pane, its screen masked before it is parsed; only a digest of
    // the masked frame is handed back as the frame's identity.
    look: {
      act: kernel.act.bind(kernel),
      redaction: kernel.redaction,
      digest: text => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16),
      // A big screen is masked in slices: the loop gets the thread back between the masker's readings.
      yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
    },
  });

  // ─── background jobs (docs/jobs.md) ─────────────────────────────────────────────────────────────────────────────
  const attachmentStore: AttachmentStore = {
    read: async () => {
      const read = await kernel.state.read(JobAttachments);
      return read.ok ? (read.value ?? EMPTY_ATTACHMENTS) : EMPTY_ATTACHMENTS;
    },
    update: async change => {
      const updated = await kernel.state.update(JobAttachments, current => change(current ?? EMPTY_ATTACHMENTS));
      return updated.ok ? updated.value : EMPTY_ATTACHMENTS;
    },
  };
  const jobService = new JobService(
    overrides.jobs?.files ?? new StateJobFiles(kernel.state, JobFiles),
    overrides.jobs?.runtime ??
      new TmuxJobRuntime(
        tmux,
        loginShell,
        processes.limits,
        openEnvironmentFor('job', message => new JobRuntimeError(message)),
        undefined,
        refusedAround('job', message => new JobRuntimeError(message)),
        agentOwnKill,
        (owner, id) => terminalNameOf({ daemon: kernel.identity.daemonId, owner, id, job: true }),
      ),
    attachmentStore,
    {
      // Which process a pid is, by its start: undefined when none runs, 'unknown' when the host cannot say.
      startOf: async pid => {
        try {
          const start = await incarnation.startOf(pid);
          return start === undefined ? undefined : String(start);
        } catch {
          return 'unknown';
        }
      },
      harnessOf: async pid => (hostPlatform === 'linux' ? await harnessAncestor(pid) : undefined),
      // The command line: /proc where there is one, else `ps` (macOS). `undefined` = no such process; 'unknown' = cannot say.
      argvOf: async pid => {
        try {
          if (hostPlatform === 'linux') {
            const words = (await readText(`/proc/${pid}/cmdline`)).split('\0').filter(word => word !== '');
            return words.length === 0 ? 'unknown' : words.join(' ');
          }
          const ran = await kernel.spawn.run('ps', ['-o', 'args=', '-p', String(pid)]);
          const text = ran.stdout.trim();
          return ran.exitCode === 0 && text !== '' ? text : ran.exitCode === 1 ? undefined : 'unknown';
        } catch (error) {
          return (error as { code?: string }).code === 'ENOENT' ? undefined : 'unknown';
        }
      },
      // WHICH FILE a pid runs, and which files are the `fy` this daemon knows (docs/jobs.md): the argv above is only text.
      executableOf: async pid =>
        await executableIdentityOf(pid, {
          platform: hostPlatform,
          lsof: async args => {
            const ran = await kernel.spawn.run('lsof', args);
            return { exitCode: ran.exitCode, stdout: ran.stdout };
          },
        }),
      trustedExecutables:
        overrides.jobs?.trustedExecutables ??
        (async () =>
          await trustedExecutables({
            execPath: process.execPath,
            which: async name => await kernel.paths.which(name),
            sourceEntry: join(import.meta.dir, '../../../cli/bin/fy.ts'),
            binaryName: BINARY_NAME,
          })),
      kill: async pid => {
        try {
          signalProcess(pid, 'SIGKILL');
        } catch {
          // already gone
        }
      },
    },
    {
      resolve: async reference => {
        const ferret = await ferrets.get(reference as FerretId).catch(() => undefined);
        return ferret?.folder === undefined ? undefined : { id: ferret.id, cwd: ferret.folder };
      },
    },
    { now: nowMs },
    { next: hex12 },
    {
      isDirectory: async path => {
        try {
          return (await stat(path)).isDirectory();
        } catch {
          return false;
        }
      },
      sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
      onEvent: event => log.info('job', event),
      binaryName: BINARY_NAME,
    },
  );
  const jobError = (error: unknown): never => {
    if (error instanceof JobServiceError)
      throw new ApiError(
        { not_found: 404, capacity: 409, bad_request: 400, conflict: 409 }[error.code],
        error.message,
        error.code,
      );
    if (error instanceof JobRuntimeError) throw new ApiError(502, error.message, 'upstream_failed');
    throw error;
  };
  /**
   * A command line and a job's log are text a secret can ride in: every answer that carries either is built inside one
   * `Redaction.read`, inside an act (§7.3). Lines, never part of one, are what an output chunk is cut on.
   */
  const shownJobs = async <T>(
    ferret: string,
    build: () => Promise<T>,
    mask: (scope: RedactionScope, value: T) => T | Promise<T>,
  ): Promise<T> => {
    const answer = await kernel.act(targetRef('terminal', `job:${ferret}`), 'read', async () => {
      const value = await build();
      const masked = await kernel.redaction.read(scope => mask(scope, value));
      return { kind: 'content' as const, data: masked as unknown as JsonValue };
    });
    if (!answer.ok) throw new ApiError(423, 'jobs are held right now; try again in a moment', 'held');
    return answer.value.data as unknown as T;
  };
  const maskJob = (scope: RedactionScope, job: JobView): JobView => ({ ...job, command: scope.text(job.command) });
  const jobSubsystem: JobSubsystem = {
    list: async ferret =>
      await shownJobs(
        ferret,
        async () => await jobService.list(ferret),
        (scope, view) => ({
          ...view,
          jobs: view.jobs.map(job => maskJob(scope, job)),
        }),
      ).catch(jobError),
    start: async (ferret, input, startedBy) =>
      await shownJobs(ferret, async () => await jobService.start(ferret, input, startedBy), maskJob).catch(jobError),
    get: async (ferret, key) =>
      await shownJobs(ferret, async () => await jobService.get(ferret, key), maskJob).catch(jobError),
    output: async (ferret, key, request) =>
      await shownJobs(
        ferret,
        async () => await jobService.output(ferret, key, request),
        async (scope, view) => ({
          ...view,
          text: await maskedText(scope, view.text),
          job: maskJob(scope, view.job),
        }),
      ).catch(jobError),
    stop: async (ferret, key, stoppedBy) =>
      await shownJobs(ferret, async () => await jobService.stop(ferret, key, stoppedBy), maskJob).catch(jobError),
    registerAttachment: async (ferret, input) => await jobService.registerAttachment(ferret, input).catch(jobError),
    unregisterAttachment: async (ferret, id) => await jobService.unregisterAttachment(ferret, id).catch(jobError),
    listAttachments: async ferret => await jobService.listAttachments(ferret).catch(jobError),
    detachAll: async (ferret, key) => await jobService.detachAll(ferret, key).catch(jobError),
  };
  kernel.jobs.add({
    id: 'jobs-retention',
    schedule: { every: milliseconds(JOB_RETENTION_EVERY_MS) },
    run: async () => {
      await jobService.sweep();
    },
  });

  kernel.jobs.add({
    id: 'jobs-orphan-attachments',
    schedule: { every: milliseconds(JOB_ORPHAN_EVERY_MS) },
    run: async () => {
      await jobService.sweepOrphans();
    },
  });
  /** Whose hand the terminal or job of this name is in. */
  const handOf = async (name: string) =>
    await handOfTerminal(
      {
        terminal: async (owner, id) => await service.known(owner, id),
        job: async (owner, id) => await jobService.startedBy(owner, id),
        view: async owner => await control.view(owner, 'terminal'),
        history: async owner => await surfaceEvents.history(owner),
      },
      name,
    );
  const typedBy = async (call: CallContext, owner: string, what: 'jobs' | 'terminals') =>
    await typedByFerret(call, owner, what, { daemonId: kernel.identity.daemonId, handOf });
  const asPerson =
    (act: RouteHandler): RouteHandler =>
    async call => {
      await personsAct(call, { daemonId: kernel.identity.daemonId, handOf });
      return await act(call);
    };
  /** What the moves and the completion backstop ask of the keeper (the `jobs.keeper` hook, docs/jobs.md). */
  const jobKeeper: JobKeeperSource = {
    attachments: async ferret => await jobService.keptAttachments(ferret).catch(() => []),
    detach: async ferret => await jobService.detachAll(ferret),
    jobs: async ferret => await jobService.keptJobs(ferret).catch(() => []),
    markReported: async (ferret, ids) => await jobService.markJobsReported(ferret, ids),
    endedUnattached: async () => await jobService.endedUnattached(JOB_BACKSTOP_GRACE_MS).catch(() => []),
    backstopCutOver: async () => await jobService.backstopCutOver().catch(() => undefined),
  };

  // ─── jobs ───────────────────────────────────────────────────────────────────────────────────────────────────────
  kernel.jobs.add({
    id: 'terminals-close-finished',
    schedule: { every: milliseconds(CLOSE_FINISHED_EVERY_MS) },
    run: async () => {
      await service.closeFinished('sweep');
    },
  });

  // What a project's own tools left in memory goes with its ferret (docs/project-tools.md).
  const keptTools = new KeptTools(hostRuntimeDirectory, async ferret => await ferrets.get(ferret as FerretId));
  kernel.jobs.add({
    id: 'terminals-kept-tools',
    schedule: { every: milliseconds(KEPT_TOOLS_EVERY_MS) },
    run: async () => await keptTools.sweep(),
  });

  // ─── the tmux release ─────────────────────────────────────────────────────────────────────────────────────────────
  // Read-only questions on a one-shot client: `tmux -V` and `display-message` on this daemon's own socket, asked fresh
  // for each doctor report as today's doctor did, each child killed at its bound. Neither starts a server.
  const releaseAfter = (ms: number, fn: () => void): (() => void) => kernel.clock.after(milliseconds(ms), fn);
  const reader = releaseReader(kernel.spawn, socketPath, releaseAfter);

  const callMeter = startCallMeter(kernel, ferrets, sentence => log.warn(sentence), hostPlatform);
  const provided: TerminalsApi = {
    ...(callMeter === undefined ? {} : { callMeter }),
    ferretMemory: async () => await processes.memory(),
    bridge: async (ferret, { words, on: called, name }) => {
      if (!(await terminalsOn(ferret))) return err(agentControlRefusal('terminal'));
      const named = SurfaceNameSchema.safeParse(name);
      if (!named.success) return err(named.error.issues[0]?.message ?? 'that is no name for a terminal');
      // tmux reads a word that ends in one as the end of its command. The mark is never empty: without it this would count as a terminal of this
      // computer, and a value the owner gives would be taken for one that stays here.
      const on = NOTHING_TO_SEE.test(called)
        ? 'another computer'
        : called.replaceAll(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/[;\s]+$/u, '');
      // The client beside this daemon. Only a daemon of a test, which runs from source, has none there and looks on its own PATH.
      const fy =
        (await kernel.hostFacts.launchedClient().catch(() => undefined)) ??
        (testDaemon ? await kernel.paths.which(BINARY_NAME) : undefined);
      if (fy === undefined)
        return err(
          `The ${BINARY_NAME} program does not stand beside this daemon, so the terminal could not be opened.`,
        );
      try {
        const opened = await service.create(ferret, {
          title: name,
          name,
          openedBy: { by: 'agent', sessionId: ferret },
          bridge: { argv: [fy, ...words], environment: { FY_HOME: stateHome }, on },
        });
        kernel.events.publish(TerminalChanged, { ferret, terminal: opened.id, change: 'opened' });
        return ok(opened);
      } catch (error) {
        if (error instanceof Error) return err(error.message);
        throw error;
      }
    },
    of: async ferret => (await service.list(ferret).catch(() => ({ terminals: [] }))).terminals,
    holders: async () => await service.holders(),
    runningJobs: async ferret => await jobService.running(ferret),
    // The Warden's looks at a ferret's own pane: read only, through the attach proof (`lib/session/pane-look.ts`).
    liveness: async (ferret, options) => await processes.look.liveness(ferret, options).catch(() => ({})),
    paneBrowsers: async ferret => await processes.look.browsers(ferret),
    // Who has the ferret's OWN pane open: the Console's polling lease and any person's tmux client (read only).
    paneWatchers: async ferret => await processes.look.watchers(ferret),
    // Re-proved fresh just before Browsers signals one: anything it cannot prove is not that browser.
    paneBrowserStill: async (ferret, browser) =>
      await processes.look.still(ferret, browser).catch(() => ({ still: false as const, why: 'not-proved' as const })),
  };

  /** The ferret limits as a port (docs/ferret-limits.md): the ACP runner puts its children in the ferret's own slice through it. */
  const placement = new LimitsPlacement(processes.limits, runner);

  // Held pipes: a child in a pane of its own on a pipe it holds, for a plugin whose agent must outlive this daemon (the ACP runner).
  const heldFiles = new HeldFiles(kernel.state, HeldPipeFolders, kernel.spawn);
  const heldPipes = new HeldPipes({
    clock: kernel.clock,
    tmux,
    launcher,
    files: heldFiles,
    proof: new HostProcessProof(),
    supported: hostPlatform === 'linux',
    which: async name => await kernel.paths.which(name),
  });

  // What is still kept here of a DELETED ferret goes: the closed lines of its agent, its control history and its launch scope (docs/retention.md).
  let toldStuck = 0;
  const forgetDeleted = async (signal: AbortSignal): Promise<void> => {
    const count = await forgetDeletedFerrets({
      places: [
        {
          ferrets: async () => await heldFiles.ferrets(),
          forget: async ferret => await heldPipes.forget(ferret as FerretId),
        },
        keptInTerminalsFile({ panes, host: paneHost, sessionOf: ferretTmuxSession }),
      ],
      deleted: async ferret => await ferrets.purgeDone?.(ferret as FerretId),
      pause: async () => await kernel.clock.sleep(milliseconds(0)),
      signal,
      // Something may stay for good (a file that is not ours): said once after a start, and again when the number changes.
      failed: count => {
        if (count !== toldStuck)
          log.warn('not everything kept of deleted ferrets could be removed; the next pass tries again', { count });
        toldStuck = count;
      },
    });
    if (count > 0) log.info('removed what was kept of deleted ferrets', { count });
  };
  kernel.jobs.add({ id: 'terminals-deleted-ferrets-start', schedule: { onceAfterStart: true }, run: forgetDeleted });
  kernel.jobs.add({
    id: 'terminals-deleted-ferrets',
    schedule: { every: milliseconds(DELETED_FERRETS_EVERY_MS) },
    run: forgetDeleted,
  });

  const routes = terminalRouteHandlers(subsystem);
  return {
    routes: {
      ...routes,
      [TerminalsEndpoints.closeFinished.key]: asPerson(routes[TerminalsEndpoints.closeFinished.key]),
      ...jobRouteHandlers(jobSubsystem, async (call, owner) => await typedBy(call, owner, 'jobs')),
      ...processes.routes,
      [TerminalsEndpoints.attach.key]: asPerson(processes.routes[TerminalsEndpoints.attach.key]),
      // The ferret's pane as text, redacted inside one read of the pane's target (a hold refuses it).
      'GET /v1/ferrets/:ferretId/snapshot': async (call: CallContext) =>
        await snapshotRoute(call, ferrets, {
          capture: async (ferret, extent, ink) => {
            // An open Console polls this every 3 s: the lease the Warden's "held" reads (a hold refusing the read still counts). The
            // chat page's activity line polls it too, but only for the visible frame (`scope=screen`, the one reader that asks): a page
            // that merely SHOWS the ferret is no person at its keys, so it takes no lease. The Console asks for the history.
            if (extent !== 'screen') consoleWatch.read(ferret);
            const pane = await panes.of(ferret as FerretId);
            if (pane === undefined) return undefined;
            const answer = await kernel.act(targetRef('terminal', pane.paneId), 'read', async () => {
              // `-e` keeps the SGR codes, for a viewer that draws them; they are masked cell for cell, never stripped.
              const args = [
                'capture-pane',
                ...(ink ? ['-e', '-p'] : ['-p']),
                ...(extent === 'screen' ? [] : ['-S', `-${String(SNAPSHOT_HISTORY_LINES)}`]),
              ];
              const captured = await tmux.execute([...args, '-t', pane.paneId]);
              if (captured.code !== 0) throw new Error(captured.stderr.trim() || `tmux exited ${captured.code}`);
              return await kernel.redaction.read(async scope => ({
                kind: 'content' as const,
                text: await (ink ? maskedInk : maskedText)(scope, captured.stdout),
              }));
            });
            if (!answer.ok) throw new ApiError(423, 'the pane is held; it cannot be read now', 'held');
            return answer.value.text;
          },
        }),
      // No shared restate here: a tmux failure carries tmux's own words (its private socket path too), so it stays a plain 500.
      ...serveEndpoints(rowsOf(TerminalsEndpoints, 'controlView', 'control', 'tools'), {
        controlView: async ({ call, params }) => {
          await typedBy(call, params.ferretId, 'terminals');
          return await tools.controlView(params.ferretId as FerretId);
        },
        control: async ({ call, params, body }) => {
          await personsAct(call, { daemonId: kernel.identity.daemonId, handOf });
          return await tools.control(params.ferretId as FerretId, body, controllerOf(call));
        },
        tools: async ({ call, params, body }) => {
          const { tool: named, ...input } = body;
          const parsed = parseToolCall(named.replace('.', '_'), input);
          if (typeof parsed === 'string') throw new ApiError(400, parsed, 'invalid_request');
          // Typed in a ferret's terminal it is that ferret's call, with what its own tools may do (docs/agent-tools.md).
          const typed = await typedBy(call, params.ferretId, 'terminals');
          if (typed !== undefined && !(await terminalsOn(typed as FerretId)))
            throw new ApiError(403, agentControlRefusal('terminal'), 'forbidden');
          const decision = decideTerminalOpener(openerCredential(call), typed);
          const caller: AgentToolCaller =
            typed !== undefined
              ? await agentCaller(typed)
              : {
                  kind: 'person',
                  sessionId: params.ferretId as FerretId,
                  ...(decision.outcome === 'attributed' ? { openedBy: decision.openedBy } : {}),
                };
          // The same answer a ferret's MCP call gets: the rendered text, and the report as `data` (`matched` included).
          // A refusal (an unknown terminal, a tool only an agent may use) is answered in its own words with a status a
          // client can branch on (v4's status for its code), as the MCP path answers it `isError`; it is never a bare 500.
          try {
            const result = await tools.call(caller, parsed);
            return { text: renderToolResult(result), data: JSON.parse(JSON.stringify(result)) as unknown };
          } catch (error) {
            if (isAgentToolError(error)) throw new ApiError(TOOL_REFUSAL_STATUS[error.code], error.message, error.code);
            throw error;
          }
        },
      }),
    },
    sockets: { 'GET /v1/ferrets/:ferretId/terminals/:terminalId/stream': terminalStreamAccept(subsystem) },
    tools: {
      terminal_list: tool('terminal_list'),
      terminal_open: tool('terminal_open'),
      terminal_send: tool('terminal_send'),
      terminal_read: tool('terminal_read'),
      terminal_wait: tool('terminal_wait'),
      terminal_close: tool('terminal_close'),
      terminal_ask_owner: tool('terminal_ask_owner'),
      terminal_request_input: tool('terminal_request_input'),
    },
    provides: { terminals: provided, placement, heldPipes },
    // At boot, before listeners: a tmux server an earlier daemon started inside a ferret's pane may still hold that
    // ferret's identity. Best effort — a failure is never a boot failure, and no value is read or logged. Each client is
    // killed at its bound, and a server that does not answer one is asked nothing more (one line says so).
    beforeListen: async () => {
      try {
        const cleared = await forgetFerretIdentity(
          new KernelTmuxProcess(boundedSpawn(kernel.spawn, IDENTITY_SCRUB_TIMEOUT_MS), socketPath),
          {
            after: releaseAfter,
            timeoutMs: IDENTITY_SCRUB_TIMEOUT_MS,
            stalled: () =>
              log.warn('the tmux server did not answer the identity scrub in time; its client was stopped', {
                timeoutMs: IDENTITY_SCRUB_TIMEOUT_MS,
              }),
          },
        );
        if (cleared.length > 0) log.info('cleared ferret identity from the tmux server', { count: cleared.length });
      } catch {
        log.warn('the tmux server identity scrub did not run');
      }
      // The first reconcile (CORE-1c): a pane whose tmux session is gone leaves terminals.json and its ring is compacted. Bounded like
      // the scrub; a server that cannot be asked prunes nothing, and the next boot asks again.
      try {
        const pruned = await pruneEndedPanes({
          panes,
          tmux: new KernelTmuxProcess(boundedSpawn(kernel.spawn, IDENTITY_SCRUB_TIMEOUT_MS), socketPath),
          pause: async ms => await new Promise<void>(resolve => kernel.clock.after(milliseconds(ms), resolve)),
        });
        if (pruned > 0) log.info('dropped ended panes from terminals.json', { count: pruned });
      } catch {
        log.warn('the ended panes could not be pruned from terminals.json');
      }
    },
    doctor: {
      // Required, as today: no tmux, no sessions. Resolved by the name every launch uses; nothing is run to find out.
      tmux: tmuxAvailabilityDoctor(async name => await kernel.paths.which(name)),
      'tmux-release': tmuxReleaseDoctor(async () => await reader.read()),
      // A server that could not be moved out of the daemon's unit means a daemon stop would stop every pane.
      'tmux-scope': async () => await processes.scopeDoctor(),
    },
    hooks: {
      'input.targets:terminal': inputTarget,
      'runners:tmux': runner,
      // The composer's `%terminal` menu (reference.catalog): the ferret's terminals. Asked only while Conversation is on.
      'reference.catalog:%terminal': new TerminalsReferenceMenu(provided),
      'jobs.keeper': () => [{ id: 'terminals', item: jobKeeper }],
      'memory.budget': () => [{ id: 'terminals', item: { bytes: async () => await processes.memoryBudgetBytes() } }],
      'terminal.roots': () => [
        {
          id: 'terminals',
          item: {
            roots: async () => await service.roots(),
            withRemoval: async <T>(path: string, remove: () => Promise<T>): Promise<T> =>
              await worktrees.withRemoval(path, remove),
            handOf,
          },
        },
      ],
    },
    subscribers: {
      // A ferret that stopped or went away: its pane leaves terminals.json, its ring is compacted or (gone) dropped (CORE-1c).
      'ferrets.changed': async (change: { readonly ferret: string; readonly state?: string; readonly gone?: true }) => {
        if (change.gone === true || change.state === 'stopped') callMeter?.ended(change.ferret, change.gone === true);
        await keptTools.changed(change);
        try {
          await endedFerretOf(panes, async ferret => await ferrets.get(ferret as FerretId))(change);
        } catch (error) {
          log.warn('could not drop an ended pane from terminals.json', {
            ferret: change.ferret,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
      'vault.holds-changed': (payload: {
        readonly target: { readonly kind: string; readonly key: string };
        readonly generation: number;
      }) => {
        if (payload.target.kind === 'terminal') generations.set(payload.target.key, payload.generation);
      },
    },
  };
}

export default implementDaemon(manifest, {
  workers: { 'call-meter': CALL_METER_WORKER_URL },
  build: ctx => buildTerminals(ctx),
  selftest: { 'tmux-release': tmuxReleaseSelftest },
});
