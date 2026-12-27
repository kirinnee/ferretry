import {
  type AcpMcpServer,
  type AttachRefusal,
  type DeliveryOutcome,
  type HarnessScreenReader,
  type QueueOutcome,
  type Runner,
  type RunnerDelivery,
  type RunnerExit,
  type RunnerHandle,
  type RunnerLook,
  type RunnerPaneIdentity,
  type RunnerPaneObservation,
  type RunnerRequestAnswer,
  type RunnerRequestOutcome,
  type RunnerStop,
  type RunnerStopOutcome,
  type RunningFerret,
  type RunSpec,
  shouldPressStopKey,
  type StartRefusal,
} from '@ferretry/core-ferrets/contract';
import { randomBytes } from 'node:crypto';
import type { ChildHandle, Clock, FerretId, Log, Redaction, SpawnPort } from '@ferretry/kernel/contract';
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import {
  ACP_PROTOCOL_VERSION,
  AcpLaunchRegistrationSchema,
  type AcpLaunchRegistration,
  AcpLaunchSchema,
  type AcpApi,
  type AcpConfig,
  type AcpExtensionMethod,
  type AcpModels,
  type AcpRecord,
  type AcpSendOutcome,
  type AcpSetOutcome,
  CLOSE_GRACE_MS,
  MAX_QUEUED_PROMPTS,
  NewSessionResultSchema,
  PermissionParamsSchema,
  PromptResultSchema,
  type RpcFailure as ExtensionFailure,
  RESTART_CUT_OFF,
  RESTART_LEFTOVER,
  SessionUpdateSchema,
  STARTUP_DEADLINE_MS,
  TERM_GRACE_MS,
  UpdateParamsSchema,
} from '../contract/index.ts';
import type { AcpHarnessDirectory } from '../contract/harness-entry.ts';
import { AgentChild } from './adapters/child.ts';
import type { ChildLedger } from './adapters/children.ts';
import type { PendingTurns, TranscriptFiles } from './adapters/transcripts.ts';
import { isSettableName, refusedArgv } from './lib/argv.ts';
import { refusedRegisteredLaunch } from './lib/registered-launch.ts';
import { agentModelsOf, confirmedOf, withCurrent } from './lib/agent-models.ts';
import { counted } from './lib/count.ts';
import { codeLabel } from './lib/codec.ts';
import { hasUnmaskable, maskDeepAsync, scopeText, scrubber, type Scrubber, secretValues } from './lib/scrub.ts';
import {
  ANSWER_TOO_LARGE,
  BAD_METHOD,
  clampDeadline,
  EXTENSION_ASK_PREFIX,
  failureOf,
  isExtensionMethod,
  jsonText,
  MAX_EXTENSION_PARAMS_BYTES,
  MAX_EXTENSION_RESULT_BYTES,
  NO_AGENT,
  TOO_LARGE,
  UNMASKABLE,
} from './lib/extension.ts';
import { mcpRefusal, wireServers } from './lib/mcp.ts';
import { metaOf, resumeMeta } from './lib/meta.ts';
import { allowOnce, choiceOf, type HeldRequest, holdRequest, outcomeOf } from './lib/permission.ts';
import {
  FRESH_VIEW,
  interruptedIn,
  lookOf,
  observationOf,
  reduce,
  type SessionEvent,
  type SessionView,
} from './lib/session.ts';

/** What the runner needs from the daemon, each one a port: nothing here reaches around them. */
export interface AcpDeps {
  readonly harnesses?: () => AcpHarnessDirectory;
  readonly spawn: SpawnPort;
  readonly clock: Clock;
  readonly redaction: Redaction;
  readonly log: Log;
  readonly transcripts: TranscriptFiles;
  /** The turn each ferret's agent is running, kept apart from the (bounded) transcript. */
  readonly pending: PendingTurns;
  /** Where each agent child is written down at spawn, so a boot after a hard kill can end what that daemon left running. */
  readonly children: ChildLedger;
  /**
   * Opens the MCP servers a launch names for THIS ferret's agent, at spawn only (any `${secret:NAME}` in their env or
   * headers). It answers the servers as they are sent in `session/new`, or why they cannot be. The runner never keeps,
   * logs or writes what it answers: not in the transcript, a log line or an error.
   */
  readonly mcp: (
    ferret: FerretId,
    servers: readonly AcpMcpServer[],
  ) => Promise<Result<readonly AcpMcpServer[], string>>;
  /**
   * Where the agent child runs (Terminals' Placement port): the argv the child execs INSIDE the ferret's own memory-capped slice
   * (Linux) or at a lowered CPU and disk priority (macOS), docs/ferret-limits.md. Absent, the command runs as it is given. An error
   * is the owner's own `enabled: true` that this host cannot honour: the agent is then not started.
   */
  readonly place?: (ferret: FerretId, command: readonly string[]) => Promise<Result<readonly string[], string>>;
}

/** One running agent. The map below holds it from a successful start until its stop. */
interface Live {
  readonly ferret: FerretId;
  readonly handle: RunnerHandle;
  readonly startedAt: RunningFerret['startedAt'];
  readonly harness: string;
  readonly permissions: 'ask' | 'allow-once';
  child: AgentChild | undefined;
  sessionId: string | undefined;
  transcript: string | undefined;
  view: SessionView;
  held: HeldRequest | undefined;
  /** How many extension requests (`request()`) to this agent are waiting for an answer now. */
  extensionsInFlight: number;
  /** The card id of the held ask an extension request caused (an MCP App's call): it ends with that request, answered cancelled. */
  extensionAsk: string | undefined;
  /** Masks the values this agent was handed (R5) in everything the runner writes from what the agent says. */
  readonly scrub: Scrubber;
  readonly correlateTool: (id: string) => string;
  readonly queue: string[];
  /** While the pending-turn marker is being kept, ahead of the prompt: a cancel must not overtake the prompt it cancels. */
  sending: Promise<void> | undefined;
  /**
   * A `session/load` replays the old conversation as updates: they are dropped, so the transcript is not doubled. It stays true
   * past the load's answer until the replay has gone quiet ({@link LOAD_SETTLE_MS}): an agent may keep streaming history after it.
   */
  replaying: boolean;
  /** How many updates were dropped as replay: the settle wait sees the replay is still going when it moves. */
  replayed: number;
  /** True from the spawn until the handshake is done: an update then counts only if it is numbered (a resumed agent re-sending what was cut off). */
  starting: boolean;
  /**
   * The highest `seq` this session has seen, the recorded ones included (read from the transcript at a resume). An update numbered at
   * or below it was seen already and is dropped, so every numbered event reaches the transcript exactly once. 0 for an agent that
   * numbers nothing: it is then never consulted.
   */
  seen: number;
  /** The backwards-seq warning is said once per agent, not once per update. */
  warnedBackwards: boolean;
  exit: RunnerExit | undefined;
  /** The prompt this agent is running now, with every record it still has to write: the end waits for it. */
  prompting: Promise<void> | undefined;
  /** What the agent listed as its models when the session opened (bounded, cleaned). */
  models: AcpModels | undefined;
  /** True while a live change of options is on its way: a prompt is held as busy until it ends. */
  configuring: boolean;
  /** A delivery has passed its idle look and is waiting in its `beforeWrite` (it may already have written a ledger entry): a change of options waits. */
  delivering: boolean;
  /** Resolves once the agent is gone AND every record it asked for is in its file (see `#finish`). */
  readonly ended: Promise<void>;
  readonly end: () => void;
}

/** A delivery failure the contract names (`runnerDeliveryFailure` reads it): nothing was sent. */
const notReady = (why: 'busy' | 'dialog' | 'exited'): Error =>
  Object.assign(new Error(`the agent is not ready: ${why}`), { deliveryFailure: { kind: 'not_ready', why } });

/** How long a loaded session's replay must be quiet before the agent counts as live, and the most a start waits for that. */
const LOAD_SETTLE_MS = 150;
const LOAD_SETTLE_MAX_MS = 1_000;
/** How long an agent gets to answer one live `session/set_config_option`. */
const SET_OPTION_DEADLINE_MS = 10_000;
/** The most an ended agent's `ended` waits for its write queue to empty. */
const SETTLE_WRITES_MS = 10_000;

const bounded = (promise: Promise<void>, clock: Clock, ms: number): Promise<void> =>
  new Promise(resolve => {
    const cancel = clock.after(milliseconds(ms), resolve);
    void promise.then(() => {
      cancel();
      resolve();
    });
  });

/**
 * THE ACP RUNNER (`runners:acp`): one agent child per ferret, spoken to as JSON-RPC over its stdin and stdout. It starts a
 * command it is given (never composes one), keeps one session per child, and turns what the agent says into the same
 * facts a tmux runner reads off a screen, so Ferrets' turn watch, live readout and send path run on it unchanged.
 */
export class AcpRunner implements Runner, AcpApi {
  readonly key = 'acp' as const;
  readonly #byHandle = new Map<string, Live>();
  readonly #byFerret = new Map<FerretId, Live>();
  readonly #starting = new Set<FerretId>();
  /** EVERY child this runner owns, from the instant it is spawned (a start still shaking hands too) until it is reaped. */
  readonly #owned = new Set<Live>();
  /** The agents that have ended and have not yet written what they still had to (see `#finish`). */
  readonly #finishing = new Set<Live>();
  /** The executables a harness registered: the only programs a command may name. */
  readonly #trusted = new Set<string>();
  /** Registry commands are exact and local to their harness key; replacing one revokes the old argv. */
  readonly #entryLaunches = new Map<
    string,
    {
      readonly descriptor: AcpLaunchRegistration;
      readonly approved: () => boolean | Promise<boolean>;
    }
  >();
  /** The variable names a harness registered: the only ones a command may set. */
  readonly #settable = new Set<string>();
  /** Each ferret's cut-off sentence as last read from its transcript, kept for a moment so an idle chat's readout does not list files twice a second. */
  readonly #interrupts = new Map<FerretId, { readonly at: number; readonly said: string | undefined }>();
  /** The ferrets whose agent the boot ended because the old daemon left it running, said once. */
  readonly #leftovers = new Set<FerretId>();
  #closing = false;
  #reaped: Promise<void> | undefined;

  constructor(private readonly deps: AcpDeps) {}

  harnesses(): AcpHarnessDirectory | undefined {
    return this.deps.harnesses?.();
  }

  registerLaunch(registration: AcpLaunchRegistration, approved: () => boolean | Promise<boolean>): void {
    const parsed = AcpLaunchRegistrationSchema.parse(registration);
    this.#entryLaunches.set(`${parsed.harness}\0${parsed.ferret}`, {
      descriptor: parsed,
      approved,
    });
  }

  unregisterLaunch(harness: string, ferret: FerretId): void {
    this.#entryLaunches.delete(`${harness}\0${ferret}`);
  }

  trust(executables: readonly string[]): void {
    for (const path of executables) {
      if (!isExactPath(path)) throw new Error('a registered executable must be an exact absolute path');
      this.#trusted.add(path);
    }
  }

  trustEnvironment(names: readonly string[]): void {
    for (const name of names) {
      if (!isSettableName(name))
        throw new Error('a registered variable must be a plain name that changes nothing a runtime loads');
      this.#settable.add(name);
    }
  }

  /**
   * Ends what a daemon killed outright left running (see {@link ChildLedger}), once: the first boot question (`gone`, `interruption`)
   * or start runs it and every later one waits for it (so a resume never races an old agent for the same ferret). The ferrets it ended say so when they are next settled.
   */
  reap(): Promise<void> {
    this.#reaped ??= this.deps.children.reap().then(
      ferrets => {
        for (const ferret of ferrets) this.#leftovers.add(ferret);
        if (ferrets.length > 0)
          this.deps.log.warn('ACP agents the previous daemon left running were stopped', { count: ferrets.length });
      },
      () => undefined,
    );
    return this.#reaped;
  }

  // ── start and resume ────────────────────────────────────────────────────────────────────────────────────────────

  async start(spec: RunSpec): Promise<Result<RunningFerret, StartRefusal>> {
    return await this.#launch(spec, undefined);
  }

  async resume(spec: RunSpec, harnessConversationId: string): Promise<Result<RunningFerret, StartRefusal>> {
    return await this.#launch(spec, harnessConversationId);
  }

  /** One ferret has one agent, and one start at a time: a second start while the first is coming up is refused, not raced. */
  async #launch(spec: RunSpec, conversation: string | undefined): Promise<Result<RunningFerret, StartRefusal>> {
    if (this.#starting.has(spec.ferret)) {
      this.deps.log.warn('an ACP start was refused: this ferret is already starting an agent', { ferret: spec.ferret });
      return err('failed');
    }
    this.#starting.add(spec.ferret);
    const used: { registration?: string; command?: object } = {};
    try {
      return await this.#launchOnce(spec, conversation, used);
    } finally {
      this.#starting.delete(spec.ferret);
      // A registration is spent by the start that matched it. A refused command (wrong argv) never burns it.
      if (used.registration !== undefined && this.#entryLaunches.get(used.registration) === used.command)
        this.#entryLaunches.delete(used.registration);
    }
  }

  async #launchOnce(
    spec: RunSpec,
    conversation: string | undefined,
    used: { registration?: string; command?: object },
  ): Promise<Result<RunningFerret, StartRefusal>> {
    const { log, clock } = this.deps;
    if (this.#closing) {
      log.warn('an ACP start was refused: the daemon is stopping', { ferret: spec.ferret });
      return err('unavailable');
    }
    const launch = AcpLaunchSchema.safeParse(spec.acp);
    if (!launch.success) {
      log.warn('an ACP start was refused: its launch block is not valid', { ferret: spec.ferret });
      return err('failed');
    }
    const entryLaunch =
      spec.harness === undefined ? undefined : this.#entryLaunches.get(`${spec.harness}\0${spec.ferret}`);
    if (spec.harness?.startsWith('acp:') && entryLaunch === undefined) return err('failed');
    const refused =
      entryLaunch === undefined
        ? refusedArgv(spec.command, this.#trusted, undefined, this.#settable)
        : refusedRegisteredLaunch(spec, entryLaunch.descriptor);
    if (refused !== undefined) {
      log.warn('an ACP start was refused by the argv guard', {
        ferret: spec.ferret,
        reason: refused,
      });
      return err('failed');
    }
    if (entryLaunch !== undefined) {
      used.registration = `${spec.harness}\0${spec.ferret}`;
      used.command = entryLaunch;
    }
    const held = this.#byFerret.get(spec.ferret);
    if (held !== undefined && held.view.phase !== 'exited') {
      log.warn('an ACP start was refused: this ferret already has an agent', {
        ferret: spec.ferret,
      });
      return err('failed');
    }
    await this.reap();
    await this.#settleCutOff(spec.ferret);
    const opened = await this.deps
      .mcp(spec.ferret, launch.data.mcpServers)
      .catch(() => err('the servers could not be opened'));
    const bad = opened.ok ? mcpRefusal(opened.value) : opened.error;
    if (!opened.ok || bad !== undefined) {
      log.warn('an ACP start was refused: its MCP servers cannot be handed over', { ferret: spec.ferret });
      return err('failed');
    }
    if (hasUnmaskable(opened.value)) {
      // A value this short cannot be hidden without mangling every line, and it must never reach a record: no agent is started with it.
      log.warn('an ACP start was refused: an MCP env or header value is too short to be kept out of the records', {
        ferret: spec.ferret,
      });
      return err('failed');
    }
    // Shutdown may have begun while the servers were being opened: nothing is spawned after it, so no child outlives the daemon.
    if (this.#closing) {
      log.warn('an ACP start was refused: the daemon is stopping', { ferret: spec.ferret });
      return err('unavailable');
    }
    // The child's own slice (Linux) or lowered priority (macOS), for every ACP agent: the wrapper execs in place, so the pid and
    // the process group below are the agent's. The guard above has already checked the command it wraps.
    const ownedCommand =
      entryLaunch === undefined
        ? spec.command
        : Object.freeze([entryLaunch.descriptor.program, ...entryLaunch.descriptor.args]);
    const placed = this.deps.place === undefined ? ok(ownedCommand) : await this.deps.place(spec.ferret, ownedCommand);
    if (!placed.ok || placed.value.length === 0) {
      // Only the owner's own `enabled: true` that this host cannot honour gets here; the words of the refusal are never logged.
      log.warn('an ACP start was refused: the ferret limits cannot be applied to the agent', { ferret: spec.ferret });
      return err('unavailable');
    }
    if (this.#closing) {
      log.warn('an ACP start was refused: the daemon is stopping', { ferret: spec.ferret });
      return err('unavailable');
    }
    // Durable BEFORE spawn: the child can emit immediately, including during resume. A failed save starts no child.
    const toolIds = await this.deps.transcripts.toolIds(spec.ferret).catch(() => undefined);
    if (toolIds === undefined || this.#closing) return err('unavailable');
    // Snapshot what spawn will receive: Placement owns only the trusted wrapper before the approved command.
    const placedCommand = Object.freeze([...placed.value]);
    const [program, ...args] = placedCommand;
    // Any await above may have yielded to an update or revoke. Never spawn an entry from an earlier approval.
    if (
      entryLaunch !== undefined &&
      (!(await Promise.resolve()
        .then(entryLaunch.approved)
        .catch(() => false)) ||
        this.#entryLaunches.get(`${spec.harness}\0${spec.ferret}`) !== entryLaunch ||
        this.#closing ||
        refusedRegisteredLaunch(spec, entryLaunch.descriptor) !== undefined ||
        refusedRegisteredLaunch(
          { ...spec, command: placedCommand.slice(-ownedCommand.length) },
          entryLaunch.descriptor,
        ) !== undefined)
    )
      return err('failed');
    let handle: ChildHandle;
    try {
      handle = this.deps.spawn.start(program as string, args, {
        cwd: entryLaunch?.descriptor.cwd ?? spec.cwd,
        env: entryLaunch?.descriptor.env ?? spec.env,
        ownGroup: true,
        forFerret: spec.ferret,
      });
    } catch {
      log.warn('an ACP agent could not be started', { ferret: spec.ferret });
      return err('unavailable');
    }
    const startedMs = this.deps.clock.nowMs();
    let end: () => void = () => undefined;
    const live: Live = {
      ferret: spec.ferret,
      handle: `acp:${spec.ferret}:${handle.pid}:${startedMs}` as RunnerHandle,
      startedAt: clock.now(),
      harness: spec.harness ?? 'acp',
      permissions: launch.data.permissions,
      child: undefined,
      sessionId: undefined,
      transcript: undefined,
      view: FRESH_VIEW,
      held: undefined,
      extensionsInFlight: 0,
      extensionAsk: undefined,
      scrub: scrubber(secretValues(opened.value)),
      correlateTool: toolIds.correlate,
      queue: [],
      sending: undefined,
      replaying: false,
      replayed: 0,
      starting: true,
      seen: 0,
      warnedBackwards: false,
      exit: undefined,
      prompting: undefined,
      models: undefined,
      configuring: false,
      delivering: false,
      ended: new Promise<void>(resolve => {
        end = resolve;
      }),
      end: () => end(),
    };
    // Owned from the spawn: a stop that comes while the handshake is still open reaches this child too.
    this.#owned.add(live);
    live.child = new AgentChild(handle, this.#events(live), clock);
    const child = live.child;
    await this.deps.children.record(spec.ferret, child.pid);
    const deadline = milliseconds(STARTUP_DEADLINE_MS);
    const initialized = await child.call(
      'initialize',
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'ferretry', version: '5' },
      },
      deadline,
    );
    if (!initialized.ok) return this.#failed(live, 'initialize', initialized.error);
    const servers = wireServers(opened.value);
    let sessionId = conversation;
    if (conversation === undefined) {
      const created = await child.call('session/new', { cwd: spec.cwd, mcpServers: servers }, deadline);
      if (!created.ok) return this.#failed(live, 'session/new', created.error);
      const parsed = NewSessionResultSchema.safeParse(created.value);
      if (!parsed.success) return this.#failed(live, 'session/new', { kind: 'error', code: -32603 });
      sessionId = parsed.data.sessionId;
      live.models = agentModelsOf(created.value);
    } else {
      live.replaying = launch.data.resume === 'session/load';
      // What this session's transcript already holds, BEFORE the agent speaks: the agent is told where to pick up (`lastSeq`), and
      // whatever it re-sends at or below that is dropped. A session that numbers nothing has none, and is asked exactly as before.
      live.transcript = this.deps.transcripts.nameOf(spec.ferret, conversation);
      live.sessionId = conversation;
      live.seen = await this.deps.transcripts.highSeq(live.transcript);
      const reopened = await child.call(
        launch.data.resume,
        {
          sessionId: conversation,
          cwd: spec.cwd,
          mcpServers: servers,
          ...(live.seen > 0 ? resumeMeta(live.seen) : {}),
        },
        deadline,
      );
      if (reopened.ok) live.models = agentModelsOf(reopened.value);
      if (reopened.ok) await this.#settleReplay(live);
      live.replaying = false;
      if (!reopened.ok) return this.#failed(live, launch.data.resume, reopened.error);
    }
    if (this.#closing) return this.#failed(live, 'startup', { kind: 'closing' });
    live.starting = false;
    live.sessionId = sessionId as string;
    live.transcript = this.deps.transcripts.nameOf(spec.ferret, live.sessionId);
    for (const [configId, value] of Object.entries(launch.data.config ?? {})) {
      const set = await child.call(
        'session/set_config_option',
        { sessionId: live.sessionId, configId, value },
        deadline,
      );
      if (!set.ok) {
        // Refused at start: what the agent said it runs stays as it said it.
        log.warn('an ACP agent did not take a config option', { ferret: spec.ferret, configId });
        continue;
      }
      if (configId === 'model' && live.models !== undefined)
        live.models = withCurrent(live.models, confirmedOf(set.value, ['model']).model);
    }
    if (live.view.phase === 'exited') return err('failed');
    this.#byHandle.set(live.handle, live);
    this.#byFerret.set(spec.ferret, live);
    log.info('an ACP agent started', { ferret: spec.ferret, pid: child.pid, resumed: conversation !== undefined });
    return ok({ handle: live.handle, pid: child.pid, startedAt: live.startedAt });
  }

  /**
   * A `session/load` counts as done when its replay goes QUIET, not on its answer alone: the wait ends once no replayed update has
   * come for {@link LOAD_SETTLE_MS}, or after {@link LOAD_SETTLE_MAX_MS} whatever the agent still sends. Replay taken for live would
   * open a message the next turn writes out as the agent's reply, and would show as a draft.
   */
  async #settleReplay(live: Live): Promise<void> {
    if (!live.replaying) return;
    const { clock } = this.deps;
    const end = clock.nowMs() + LOAD_SETTLE_MAX_MS;
    for (;;) {
      const before = live.replayed;
      await new Promise<void>(resolve => clock.after(milliseconds(LOAD_SETTLE_MS), resolve));
      if (live.replayed === before || clock.nowMs() >= end) return;
    }
  }

  /** A start that did not come up: the child is ended and the reason is the method and an error CODE, never the agent's words. */
  #failed(
    live: Live,
    method: string,
    failure: { readonly kind: string; readonly code?: number },
  ): Result<RunningFerret, StartRefusal> {
    this.deps.log.warn('an ACP agent did not come up', {
      ferret: live.ferret,
      method,
      failure: failure.kind,
      // An agent picks its own numbers: only a code the protocol defines is named, so none can carry a value Ferretry handed it.
      ...(failure.code === undefined ? {} : { code: codeLabel(failure.code) }),
    });
    live.child?.kill('SIGKILL');
    return err('failed');
  }

  // ── what the agent says ─────────────────────────────────────────────────────────────────────────────────────────

  #events(live: Live) {
    return {
      request: (id: string | number, method: string, params: unknown) => this.#onRequest(live, id, method, params),
      notification: (method: string, params: unknown) => this.#onNotification(live, method, params),
      fault: (fault: string) =>
        this.deps.log.warn('an ACP agent wrote a bad frame and was ended', { ferret: live.ferret, fault }),
      exit: (status: number | undefined) => {
        live.exit = status === undefined ? {} : { status };
        live.held = undefined;
        // The child led its own group: whatever it left running (a descendant holding a pipe) ends with it, once, as it is reaped.
        // The child is then retired from every list: no later stop signals a pid or group it no longer owns.
        live.child?.sweepGroup();
        this.#owned.delete(live);
        if (live.child !== undefined) void this.deps.children.retire(live.ferret, live.child.pid);
        this.#record(live, { t: 'exited', at: this.deps.clock.now() });
        this.#finishing.add(live);
        void this.#finish(live).finally(() => this.#finishing.delete(live));
        this.deps.log.info('an ACP agent ended', {
          ferret: live.ferret,
          status: status ?? null,
          stderrBytes: live.child?.stderrBytes ?? 0,
        });
      },
    };
  }

  #onRequest(live: Live, id: string | number, method: string, params: unknown): void {
    const child = live.child;
    if (child === undefined) return;
    if (method !== 'session/request_permission') {
      child.respondError(id, -32601, 'method not found');
      return;
    }
    const parsed = PermissionParamsSchema.safeParse(params);
    // Not while the handshake is open: the session id is set early (so a resumed agent's re-sends are placed), but nothing can be
    // asked of the person yet. The agent is told no, as before, and goes on to answer the handshake.
    if (live.starting || !parsed.success || parsed.data.sessionId !== live.sessionId || live.held !== undefined) {
      child.respondError(id, -32602, 'invalid params');
      return;
    }
    const at = this.deps.clock.now();
    const chosen = live.permissions === 'allow-once' ? allowOnce(parsed.data) : undefined;
    const toolTitle = parsed.data.toolCall.title ?? parsed.data.toolCall.kind ?? 'tool call';
    if (chosen !== undefined) {
      // The agent's one-time allow, taken because the launch said so: never an `always`, and written down that it was.
      const option = parsed.data.options.find(candidate => candidate.optionId === chosen);
      child.respond(id, { outcome: { outcome: 'selected', optionId: chosen } });
      this.#record(live, { t: 'chose', at, tool: toolTitle, label: option?.name ?? chosen, auto: true });
      this.deps.log.info('an ACP request was allowed once by the launch mode', { ferret: live.ferret });
      return;
    }
    // An ask the agent makes FOR an extension request (an MCP App's call) carries the extension prefix on its tool call id.
    const asksForExtension = parsed.data.toolCall.toolCallId.startsWith(EXTENSION_ASK_PREFIX);
    void this.deps.redaction
      .read(scope =>
        holdRequest(id, randomBytes(8).toString('hex'), parsed.data, live.harness, text =>
          scope.text(live.scrub.text(text)),
        ),
      )
      .then(held => {
        if (live.view.phase === 'exited') return;
        if (asksForExtension && live.extensionsInFlight === 0) {
          // The request this ask belonged to already ended: nobody is waiting for the answer, so nobody is asked.
          child.respond(id, { outcome: { outcome: 'cancelled' } });
          return;
        }
        if (live.held !== undefined) {
          // Another request settled first: this one gets the answer a malformed one does, never silence.
          child.respondError(id, -32602, 'invalid params');
          return;
        }
        live.held = held;
        if (asksForExtension) live.extensionAsk = held.requestId;
        this.#record(live, { t: 'asked', at, tool: held.toolTitle, labels: held.choices.map(choice => choice.label) });
      });
  }

  #onNotification(live: Live, method: string, params: unknown): void {
    if (method !== 'session/update') return;
    if (live.replaying) {
      live.replayed += 1;
      return;
    }
    const envelope = UpdateParamsSchema.safeParse(params);
    if (!envelope.success || envelope.data.sessionId !== live.sessionId) return;
    const meta = metaOf(params, envelope.data.update);
    // During the handshake only a numbered update counts: a resumed agent re-sends what a restart cut off, nothing else is expected.
    if (live.starting && meta.seq === undefined) return;
    if (meta.seq !== undefined) {
      // EXACTLY ONCE: a position at or below the highest seen is a re-send (a resume replaying, an agent repeating itself).
      if (meta.seq <= live.seen) {
        // A number that goes BACKWARDS once the agent is up is not a re-send: said once per agent, in fixed words, no values.
        if (meta.seq < live.seen && !live.starting && !live.warnedBackwards) {
          live.warnedBackwards = true;
          this.deps.log.warn('an ACP agent numbered an update below one it already sent: it was dropped', {
            ferret: live.ferret,
          });
        }
        return;
      }
      live.seen = meta.seq;
    }
    const at = this.deps.clock.now();
    const update = SessionUpdateSchema.safeParse(envelope.data.update);
    if (update.success) {
      const opaque =
        'toolCallId' in update.data && typeof update.data.toolCallId === 'string'
          ? live.correlateTool(update.data.toolCallId)
          : undefined;
      this.#record(live, {
        t: 'update',
        update: {
          ...(live.scrub.deep(update.data) as typeof update.data),
          ...(opaque === undefined ? {} : { toolCallId: opaque }),
        },
        at,
        ...(meta.seq === undefined ? {} : { seq: meta.seq }),
        // An app rides on a tool call's own update; on any other kind it is not read.
        ...(meta.app !== undefined && 'toolCallId' in update.data ? { app: meta.app } : {}),
      });
    }
    // A compaction is its own record, whatever kind of update carried it (an agent names it in `_meta`, not in a standard update).
    if (meta.compaction !== undefined)
      this.#record(live, {
        t: 'compaction',
        at,
        compaction: meta.compaction,
        ...(meta.seq === undefined ? {} : { seq: meta.seq }),
      });
  }

  #record(live: Live, event: SessionEvent): void {
    const next = reduce(live.view, event);
    live.view = next.view;
    if (live.transcript !== undefined && next.records.length > 0) {
      const records = next.records.map(record => {
        const masked = live.scrub.record(record);
        return 'id' in record ? ({ ...masked, id: record.id } as typeof record) : masked;
      });
      void this.deps.transcripts.append(live.transcript, records);
    }
  }

  // ── prompts ─────────────────────────────────────────────────────────────────────────────────────────────────────

  #startPrompt(live: Live, text: string): void {
    const running = this.#prompt(live, text).finally(() => {
      if (live.prompting === running) live.prompting = undefined;
    });
    live.prompting = running;
  }

  /**
   * An agent has ended: it SAYS so (`live.ended`) only when the prompt it was running has written its closing records and the
   * file's write queue has taken everything it was asked, so whoever hears it (a stop, the Tail's route switch) can read the file
   * to its end. Bounded: a prompt or a disk that never answers does not hold the end for ever.
   */
  async #finish(live: Live): Promise<void> {
    const { clock } = this.deps;
    try {
      if (live.prompting !== undefined)
        await bounded(
          live.prompting.catch(() => undefined),
          clock,
          TERM_GRACE_MS,
        );
      if (live.transcript !== undefined)
        await bounded(this.deps.transcripts.settled(live.transcript), clock, SETTLE_WRITES_MS);
    } finally {
      live.end();
    }
  }

  /**
   * Resolves when nothing more will be written to the record file `file` for this ferret: the agent that has it open has ended and
   * its write queue is empty (or no agent has it open). The caller bounds the wait.
   */
  async written(ferret: string, file: string): Promise<void> {
    const mine = [...this.#owned, ...this.#finishing].filter(
      live =>
        live.ferret === ferret &&
        live.transcript !== undefined &&
        this.deps.transcripts.fileOf(live.transcript) === file,
    );
    for (const live of mine) await live.ended;
    // What is still queued for the file lands first, whoever asked for it.
    await this.deps.transcripts.settledFile(file);
  }

  /** Sends one prompt and, when it ends, the next held one. The first lines run before any await: the phase is `busy` at once. */
  async #prompt(live: Live, text: string): Promise<void> {
    const child = live.child;
    if (child === undefined || live.sessionId === undefined) return;
    // A new prompt ends whatever a restart cut off: the cached reading of it goes with it.
    this.#interrupts.delete(live.ferret);
    this.#record(live, { t: 'prompt-begun', at: this.deps.clock.now() });
    // Written BEFORE the prompt is sent: a restart that cuts this turn off finds it, however long the transcript has grown.
    if (live.transcript !== undefined) {
      live.sending = this.deps.pending.mark(live.ferret, live.transcript, this.deps.clock.now());
      await live.sending;
      live.sending = undefined;
    }
    const answered = await child.call(
      'session/prompt',
      { sessionId: live.sessionId, prompt: [{ type: 'text', text }] },
      undefined,
      () => this.#record(live, { t: 'prompt-sent', text, at: this.deps.clock.now() }),
    );
    // The daemon is going down: the agent was ended by that, not by itself. The turn stays pending, to be said after the restart.
    if (this.#closing) return;
    const at = this.deps.clock.now();
    live.held = undefined;
    if (!answered.ok) {
      const exited = answered.error.kind === 'exited';
      if (!exited)
        this.#record(live, {
          t: 'error',
          at,
          message: `the agent reported an error (${answered.error.kind === 'error' ? codeLabel(answered.error.code) : answered.error.kind})`,
        });
      this.#record(live, { t: 'prompt-ended', at, cause: exited ? 'agent-exited' : 'agent-error' });
      await this.deps.pending.clear(live.ferret);
      return;
    }
    const result = PromptResultSchema.safeParse(answered.value);
    this.#record(live, {
      t: 'prompt-ended',
      at,
      ...(result.success
        ? {
            stopReason: result.data.stopReason,
            ...(result.data.usage === undefined ? {} : { usage: usageOf(result.data.usage) }),
          }
        : { cause: 'agent-error' as const }),
    });
    await this.deps.pending.clear(live.ferret);
    const next = live.queue.shift();
    if (next !== undefined && live.view.phase === 'idle') await this.#prompt(live, next);
  }

  async deliver(handle: RunnerHandle, delivery: RunnerDelivery, ferret?: FerretId): Promise<DeliveryOutcome> {
    const live = this.#liveOf(handle, ferret);
    if (live === undefined) throw notReady('exited');
    if (live.view.phase === 'busy' || live.configuring) throw notReady('busy');
    if (live.held !== undefined) throw notReady('dialog');
    if (delivery.text.trimStart().startsWith('/')) throw new Error('an ACP agent takes no slash commands');
    // Marked under way BEFORE `beforeWrite` (which may write the first turn's ledger entry): a change of options is then refused as busy,
    // and nothing is refused after the ledger.
    live.delivering = true;
    try {
      await delivery.beforeWrite?.();
      this.#startPrompt(live, delivery.text);
    } finally {
      live.delivering = false;
    }
    return 'turn-started';
  }

  async queue(handle: RunnerHandle, text: string, ferret?: FerretId): Promise<QueueOutcome> {
    const live = this.#liveOf(handle, ferret);
    if (live === undefined) throw notReady('exited');
    if (live.view.phase === 'idle' && live.held === undefined && !live.configuring) {
      this.#startPrompt(live, text);
      return 'left';
    }
    if (live.queue.length >= MAX_QUEUED_PROMPTS) throw notReady('busy');
    live.queue.push(text);
    return 'held';
  }

  async send(ferret: string, text: string): Promise<AcpSendOutcome> {
    const live = this.#byFerret.get(ferret as FerretId);
    if (live === undefined || live.view.phase === 'exited') return 'unavailable';
    if (live.view.phase === 'idle' && live.held === undefined && !live.configuring) {
      this.#startPrompt(live, text);
      return 'handed';
    }
    if (live.queue.length >= MAX_QUEUED_PROMPTS) return 'unavailable';
    live.queue.push(text);
    return 'handed';
  }

  /**
   * One request to the ferret's live agent in an extension method (`_ferretry/…`), for a harness's own protocol (an MCP App call the
   * person approved). BOUNDED: the method namespace is closed, the params and the answer have a size, the wait has a deadline and
   * the agent's pending requests have a limit. MASKED: the answer passes the runner's own scrubber and the kernel's Vault masker
   * before it leaves. NEVER LOGGED: neither the params nor the answer reach a log line or the transcript, and a failure is said in
   * fixed words, never the agent's.
   */
  async request(
    ferret: string,
    method: AcpExtensionMethod,
    params: unknown,
    deadlineMs: number,
  ): Promise<Result<unknown, ExtensionFailure>> {
    if (!isExtensionMethod(method)) return err(BAD_METHOD);
    const live = this.#byFerret.get(ferret as FerretId);
    const child = live?.child;
    if (live === undefined || child === undefined || live.view.phase === 'exited') return err(NO_AGENT);
    const sent = jsonText(params);
    if (sent === undefined || sent.length > MAX_EXTENSION_PARAMS_BYTES) return err(TOO_LARGE);
    live.extensionsInFlight += 1;
    const answered = await child.call(method, params, milliseconds(clampDeadline(deadlineMs))).finally(() => {
      live.extensionsInFlight -= 1;
      this.#endExtensionAsk(live);
    });
    if (!answered.ok) return err(failureOf(answered.error));
    const received = jsonText(answered.value);
    if (received === undefined || received.length > MAX_EXTENSION_RESULT_BYTES) return err(ANSWER_TOO_LARGE);
    const masked = await this.deps.redaction
      .read(async scope => await maskDeepAsync(live.scrub.deep(answered.value), scopeText(scope)))
      .catch(() => undefined);
    // A masker that fails drops the answer (fail closed), as it does for a record.
    return masked === undefined && answered.value !== undefined ? err(UNMASKABLE) : ok(masked);
  }

  /**
   * An ask an extension request caused lives no longer than that request: when the last one settles (an answer, the deadline, the agent
   * ending), a card still held for it is answered cancelled and dropped, so it cannot be allowed after the app was told the call failed and
   * cannot keep the model's own asks out (one card is held at a time).
   */
  #endExtensionAsk(live: Live): void {
    const held = live.held;
    if (live.extensionsInFlight > 0 || held === undefined || held.requestId !== live.extensionAsk) return;
    live.extensionAsk = undefined;
    live.held = undefined;
    live.child?.respond(held.rpcId, { outcome: { outcome: 'cancelled' } });
  }

  /**
   * Sets options on the ferret's LIVE session, one `session/set_config_option` per option, between turns only. `busy` (nothing sent) while a
   * turn runs, a prompt is held or being written, or the agent waits for an answer. What counts afterwards is what the AGENT returns as
   * current: an option it does not report is absent from `confirmed`, never filled in from the request. A call the agent answers with an
   * error (or does not know) is `refused`, even when an earlier option of the same change was already taken (the caller reads the model
   * the agent now runs from `agentModels`, which is updated from what each answer reported).
   */
  async setOptions(ferret: string, options: AcpConfig): Promise<AcpSetOutcome> {
    const live = this.#byFerret.get(ferret as FerretId);
    const child = live?.child;
    if (live === undefined || child === undefined || live.sessionId === undefined || live.view.phase === 'exited')
      return { kind: 'unavailable' };
    if (this.#occupied(live)) return { kind: 'busy' };
    live.configuring = true;
    try {
      const names = (Object.keys(options) as (keyof AcpConfig)[]).filter(name => options[name] !== undefined);
      const confirmed: Record<string, string> = {};
      for (const configId of names) {
        const answered = await child.call(
          'session/set_config_option',
          { sessionId: live.sessionId, configId, value: options[configId] },
          milliseconds(SET_OPTION_DEADLINE_MS),
        );
        if (!answered.ok) {
          this.deps.log.warn('an ACP agent did not take a live config option', { ferret, configId });
          // What it did take before this one still counts (a model taken, a level refused): the caller records it, never loses it.
          if (Object.keys(confirmed).length > 0) break;
          return { kind: 'refused' };
        }
        Object.assign(confirmed, confirmedOf(answered.value, [configId]));
      }
      if (names.includes('model') && live.models !== undefined) live.models = withCurrent(live.models, confirmed.model);
      return { kind: 'set', confirmed: confirmed as AcpConfig };
    } finally {
      live.configuring = false;
      // A message that was held while the options went through goes now, so a change never costs a message its turn.
      // Look first, take after: a prompt that began meanwhile (a delivery waiting in its `beforeWrite` when the change started)
      // leaves the held message where it is, for that prompt's own end to send.
      if (
        live.queue.length > 0 &&
        live.view.phase === 'idle' &&
        live.held === undefined &&
        live.prompting === undefined
      ) {
        const next = live.queue.shift();
        if (next !== undefined) this.#startPrompt(live, next);
      }
    }
  }

  agentModels(ferret: string): AcpModels | undefined {
    return this.#byFerret.get(ferret as FerretId)?.models;
  }

  async session(ferret: string): Promise<string | undefined> {
    return this.#byFerret.get(ferret as FerretId)?.sessionId;
  }

  async recordFile(ferret: string): Promise<string | undefined> {
    // The open session's file, never the one written last while a session is open: a late write into an older one would move
    // the Tail to it and back.
    const name =
      this.#byFerret.get(ferret as FerretId)?.transcript ?? (await this.deps.transcripts.latest(ferret as FerretId));
    return name === undefined ? undefined : this.deps.transcripts.fileOf(name);
  }

  async records(ferret: string, limit: number): Promise<readonly AcpRecord[]> {
    const live = this.#byFerret.get(ferret as FerretId);
    const name = live?.transcript ?? (await this.deps.transcripts.latest(ferret as FerretId));
    return name === undefined ? [] : await this.deps.transcripts.records(name, limit);
  }

  /**
   * The reply being written now (see {@link AcpApi.draft}). The whole block is scrubbed again (a value split across two chunks was
   * in neither), and a trailing run that may be the start of a runner-only value is held back (the daemon's own hold-back knows only
   * the vault's values). The id carries this life's handle (agent pid and start instant): the generation restarts at 0 in every
   * life, so without it the first reply after a restart or resume would reuse the previous life's id.
   */
  draft(ferret: string): { readonly id: string; readonly text: string } | undefined {
    const live = this.#byFerret.get(ferret as FerretId);
    const merging = live?.view.merging;
    if (live === undefined || live.view.phase !== 'busy' || merging?.kind !== 'assistant') return undefined;
    return { id: `${live.handle}:${merging.started}`, text: live.scrub.draft(merging.text) };
  }

  // ── turns, requests, signals ────────────────────────────────────────────────────────────────────────────────────

  async stopTurn(handle: RunnerHandle, stop: RunnerStop, ferret?: FerretId): Promise<RunnerStopOutcome> {
    const live = this.#liveOf(handle, ferret);
    if (live === undefined) throw notReady('exited');
    const working = live.view.phase === 'busy';
    if (!shouldPressStopKey(working, stop)) return { pressed: false, working };
    this.#cancel(live);
    return { pressed: true, working: live.view.phase === 'busy' };
  }

  /** `session/cancel`; a request still held is answered cancelled, as the protocol requires. */
  #cancel(live: Live): void {
    if (live.sending !== undefined) {
      void live.sending.then(() => this.#cancel(live));
      return;
    }
    if (live.held !== undefined) {
      live.child?.respond(live.held.rpcId, { outcome: { outcome: 'cancelled' } });
      live.held = undefined;
    }
    live.child?.notify('session/cancel', { sessionId: live.sessionId });
  }

  async answerRequest(
    handle: RunnerHandle,
    requestId: string,
    answer: RunnerRequestAnswer,
    ferret?: FerretId,
  ): Promise<RunnerRequestOutcome> {
    const live = this.#liveOf(handle, ferret);
    const held = live?.held;
    if (live === undefined || held === undefined || held.requestId !== requestId) return 'gone';
    const choice = choiceOf(held, answer);
    if (choice === 'invalid_choice') return 'invalid_choice';
    live.held = undefined;
    live.child?.respond(held.rpcId, outcomeOf(choice));
    this.#record(live, {
      t: 'chose',
      at: this.deps.clock.now(),
      tool: held.toolTitle,
      label: choice.label,
      auto: false,
    });
    return 'answered';
  }

  async signal(handle: RunnerHandle, signal: 'interrupt' | 'terminate', ferret?: FerretId): Promise<void> {
    const live = this.#liveOf(handle, ferret);
    if (live === undefined) return;
    // The runner's own interrupt is the protocol's cancel: no key exists here, and no signal that could end the agent.
    if (signal === 'interrupt') this.#cancel(live);
    else live.child?.kill('SIGTERM');
  }

  // ── stop, attach, the facts a turn watch reads ──────────────────────────────────────────────────────────────────

  async stop(handle: RunnerHandle, how: 'polite' | 'now', ferret?: FerretId): Promise<void> {
    const live = this.#byHandle.get(handle);
    const child = live?.child;
    if (live === undefined || child === undefined || (ferret !== undefined && live.ferret !== ferret)) return;
    const { clock } = this.deps;
    const exited = (): boolean => live.view.phase === 'exited';
    if (how === 'polite' && !exited()) {
      // `session/close` lets the agent flush what it keeps; then SIGTERM, then SIGKILL, each after its grace.
      await bounded(
        child.call('session/close', { sessionId: live.sessionId }, milliseconds(CLOSE_GRACE_MS)).then(() => undefined),
        clock,
        CLOSE_GRACE_MS,
      );
      await bounded(live.ended, clock, 1_000);
      if (!exited()) {
        child.kill('SIGTERM');
        await bounded(live.ended, clock, TERM_GRACE_MS);
      }
    }
    if (!exited()) {
      child.kill('SIGKILL');
      await bounded(live.ended, clock, TERM_GRACE_MS);
    }
    // A stop is done when the agent's last records are in its file: whoever stopped it (a route switch) reads the file next.
    await bounded(live.ended, clock, SETTLE_WRITES_MS);
    this.#byHandle.delete(handle);
    if (this.#byFerret.get(live.ferret) === live) this.#byFerret.delete(live.ferret);
  }

  async attach(
    handle: RunnerHandle,
    _harness?: string,
    _reader?: HarnessScreenReader,
    ferret?: FerretId,
  ): Promise<Result<RunningFerret, AttachRefusal>> {
    const live = this.#byHandle.get(handle);
    if (live === undefined || live.view.phase === 'exited' || live.child === undefined) return err('gone');
    if (ferret !== undefined && live.ferret !== ferret) return err('mismatch');
    return ok({ handle, pid: live.child.pid, startedAt: live.startedAt });
  }

  async alive(handle: RunnerHandle, ferret?: FerretId): Promise<boolean> {
    return this.#liveOf(handle, ferret) !== undefined;
  }

  /** Proved gone: this daemon holds no agent for the ferret at all (every child dies with the daemon). */
  async gone(ferret: FerretId): Promise<boolean> {
    await this.reap();
    return !this.#byFerret.has(ferret);
  }

  async exited(ferret: FerretId, handle: RunnerHandle): Promise<RunnerExit | undefined> {
    const live = this.#byFerret.get(ferret);
    return live !== undefined && live.handle === handle && live.view.phase === 'exited' ? (live.exit ?? {}) : undefined;
  }

  async identify(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerPaneIdentity | 'gone' | undefined> {
    const live = this.#byHandle.get(handle);
    if (live === undefined) return 'gone';
    if (ferret !== undefined && live.ferret !== ferret) return undefined;
    return { handle, ...(live.child === undefined ? {} : { pid: live.child.pid }), processStart: live.startedAt };
  }

  /**
   * Whether anything is under way: a turn, a question held for a person, a prompt being written or waiting in the queue, a change of
   * options or a replay, or an extension call a person approved (it runs OUTSIDE a turn, so the phase stays idle while it does).
   */
  #occupied(live: Live): boolean {
    return (
      live.view.phase !== 'idle' ||
      live.held !== undefined ||
      live.sending !== undefined ||
      live.prompting !== undefined ||
      live.queue.length > 0 ||
      live.configuring ||
      live.delivering ||
      live.replaying ||
      live.extensionsInFlight > 0
    );
  }

  async quiet(handle: RunnerHandle, ferret: FerretId): Promise<'idle' | 'busy' | undefined> {
    const live = this.#liveOf(handle, ferret);
    if (live === undefined) return undefined;
    return this.#occupied(live) ? 'busy' : 'idle';
  }

  async look(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerLook | undefined> {
    const live = this.#liveOf(handle, ferret);
    if (live === undefined) return undefined;
    return await this.deps.redaction.read(scope =>
      lookOf(
        live.view,
        live.held,
        text => scope.text(live.scrub.text(text)),
        live.transcript === undefined ? undefined : this.deps.transcripts.failing(live.transcript),
      ),
    );
  }

  async observe(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerPaneObservation | undefined> {
    const live = this.#byHandle.get(handle);
    if (live === undefined || (ferret !== undefined && live.ferret !== ferret)) return undefined;
    return await this.deps.redaction.read(scope => ({
      ...observationOf(live.view, live.held, text => scope.text(live.scrub.text(text))),
      ...(!live.starting && !live.replaying
        ? { queueEmpty: live.queue.length === 0 && live.sending === undefined }
        : {}),
    }));
  }

  /**
   * The turn a daemon restart cut off, said out loud. Every agent child dies with the daemon, so a ferret this daemon holds no
   * agent for, whose pending-turn marker is still there (written before the prompt, removed when it ended), was cut off: that is
   * written into the transcript once (the turn aborted, and the sentence as an error record) and returned for the journal.
   * The marker is the proof, not the transcript's tail: it holds however long the turn ran. A turn that ended, or a ferret this
   * daemon runs, answers `undefined`.
   */
  async interruption(ferret: FerretId): Promise<string | undefined> {
    await this.reap();
    if (this.#byFerret.has(ferret)) return undefined;
    return await this.#settleCutOff(ferret);
  }

  async #settleCutOff(ferret: FerretId): Promise<string | undefined> {
    this.#interrupts.delete(ferret);
    const pending = await this.deps.pending.take(ferret);
    const left = this.#leftovers.delete(ferret);
    if (pending === undefined) {
      // An agent the old daemon left running was ended, though no turn was running: that is still said, in the journal's words.
      return left ? RESTART_LEFTOVER : undefined;
    }
    const at = this.deps.clock.now();
    await this.deps.transcripts.append(pending.transcript, [
      { v: 1, at, kind: 'turn', state: 'aborted', cause: 'daemon-restart' },
      { v: 1, at, kind: 'error', message: RESTART_CUT_OFF },
      ...(left ? [{ v: 1 as const, at, kind: 'error' as const, message: RESTART_LEFTOVER }] : []),
    ]);
    return left ? `${RESTART_CUT_OFF}. ${RESTART_LEFTOVER}` : RESTART_CUT_OFF;
  }

  /**
   * The sentence of a turn a restart cut off, read again from the ferret's own transcript and never consumed: it stays the ferret's
   * last word until its next prompt, so the live readout still shows it after the ferret was resumed. A ferret this daemon runs
   * a turn for says nothing.
   */
  async interrupted(ferret: FerretId): Promise<string | undefined> {
    if (this.#byFerret.get(ferret)?.view.phase === 'busy') return undefined;
    const now = this.deps.clock.nowMs();
    const kept = this.#interrupts.get(ferret);
    if (kept !== undefined && now - kept.at < INTERRUPTED_CACHE_MS) return kept.said;
    // The ferret's newest transcript: a resume that opened a new session has written nothing there yet, so the cut-off turn's is it.
    const name = await this.deps.transcripts.latest(ferret);
    const said = name === undefined ? undefined : interruptedIn(await this.deps.transcripts.records(name, 40));
    this.#interrupts.set(ferret, { at: now, said });
    return said;
  }

  /**
   * The daemon is stopping: every agent it started ends with it, group and all, and nothing is left to linger or to be started a
   * second time by the next daemon. Their turns stay pending (see {@link AcpRunner.interruption}).
   */
  async shutdown(): Promise<void> {
    this.#closing = true;
    this.deps.transcripts.stop();
    // Every child owned right now, one still starting included; a child already reaped is gone from the set and never signalled.
    const all = [...this.#owned];
    for (const live of all) live.child?.kill('SIGKILL');
    await Promise.all(all.map(async live => await bounded(live.ended, this.deps.clock, TERM_GRACE_MS)));
  }

  #liveOf(handle: RunnerHandle, ferret?: FerretId): Live | undefined {
    const live = this.#byHandle.get(handle);
    if (live === undefined || live.view.phase === 'exited') return undefined;
    return ferret !== undefined && live.ferret !== ferret ? undefined : live;
  }
}

/** How long a ferret's cut-off sentence is trusted before its transcript is read again (a new prompt clears it at once). */
const INTERRUPTED_CACHE_MS = 5_000;

const usageOf = (usage: { readonly inputTokens?: number | undefined; readonly outputTokens?: number | undefined }) => ({
  ...(usage.inputTokens === undefined ? {} : { inputTokens: counted(usage.inputTokens) }),
  ...(usage.outputTokens === undefined ? {} : { outputTokens: counted(usage.outputTokens) }),
});

/** An exact absolute path: no `.` or `..` part, no doubled or trailing `/`, no NUL. */
const isExactPath = (path: string): boolean =>
  typeof path === 'string' &&
  path.startsWith('/') &&
  path !== '/' &&
  !path.includes('\0') &&
  path
    .slice(1)
    .split('/')
    .every(part => part !== '' && part !== '.' && part !== '..');
