import {
  type AcpMcpServer,
  type AttachRefusal,
  type DeliveryOutcome,
  type HandOver,
  handsOver,
  type HarnessScreenReader,
  type QueueOutcome,
  type RunnerQueueOptions,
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
import type { HeldPipe } from '@ferretry/plugin-terminals/contract';
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import {
  ACP_PROTOCOL_VERSION,
  AcpLaunchRegistrationSchema,
  type AcpLaunchRegistration,
  AcpLaunchSchema,
  type AcpApi,
  type AcpConfig,
  type AcpRun,
  type AcpExtensionMethod,
  type AcpModels,
  type AcpRecord,
  type AcpSendOutcome,
  type AcpSetOutcome,
  CLOSE_GRACE_MS,
  MAX_QUEUED_PROMPTS,
  NewSessionResultSchema,
  type PermissionParams,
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
import { AgentChild, type AgentPeer, type RpcFailure as ChildFailure } from './adapters/child.ts';
import { type HeldLine, HeldAgentChild, RunSteps } from './adapters/held-agent.ts';
import { HeldJoins } from './held-join.ts';
import {
  BIG_PROMPT_BYTES,
  endExact,
  queueHasRoom,
  runFits,
  ferretOfHandle,
  giveBack,
  type HeldDeps,
  placeBehind,
  placeForDesk,
  placeNotBack,
  SAID,
  withoutPrompt,
  WORK_UPDATES,
} from './held-runs.ts';
import type { ChildLedger } from './adapters/children.ts';
import type { PendingTurns, TranscriptFiles } from './adapters/transcripts.ts';
import { isSettableName, refusedArgv } from './lib/argv.ts';
import { refusedRegisteredLaunch } from './lib/registered-launch.ts';
import { agentModelsOf, confirmedOf, withCurrent } from './lib/agent-models.ts';
import { counted } from './lib/count.ts';
import { codeLabel, encodeRequest } from './lib/codec.ts';
import { hasUnmaskable, maskDeepAsync, scopeText, scrubber, type Scrubber, secretValues } from './lib/scrub.ts';
import {
  ANSWER_TOO_LARGE,
  BAD_METHOD,
  clampDeadline,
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
import { AskDesk, type AskDeskPorts } from './lib/ask-desk.ts';
import { holdRequest } from './lib/permission.ts';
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
  /**
   * The end of all an agent started (Terminals' Placement port, one rule with a ferret in a window). Absent, a stop ends the agent and
   * its process group alone.
   */
  readonly ends?: {
    readonly began: (
      ferret: FerretId,
      agent: { readonly pid: number; readonly command?: readonly string[] },
    ) => Promise<void>;
    readonly end: (ferret: FerretId, endAgent: () => Promise<void>) => Promise<void>;
    readonly noteStarted: (ferret: FerretId) => Promise<void>;
  };
  /**
   * Holds each agent in a holder of its own that outlives the daemon (Terminals' held pipes) and the journals of their runs. Absent,
   * or where this host cannot hold pipes, an agent is a child of the daemon as it always was.
   */
  readonly held?: HeldDeps;
  /**
   * The word of whoever keeps a ferret's work (Ferrets' `workRule`, docs/board.md "Every wish gets its task"): what the agent reads beside
   * a prompt, and why a command that hands work over may not run yet. Bounded by its owner; no answer says nothing and holds nothing.
   */
  readonly rule?: {
    readonly note: (ferret: FerretId) => Promise<string | undefined>;
    readonly handOver: (ferret: FerretId, acts: readonly HandOver[]) => Promise<string | undefined>;
  };
  /** A yes nobody gave (the agent went on with a question Ferretry did not answer): one line in the security log, names and ids only. */
  readonly audit?: (event: { readonly ferret: FerretId; readonly requestId: string }) => void;
}

/** One running agent. The map below holds it from a successful start until its stop. */
export interface Live {
  readonly ferret: FerretId;
  readonly handle: RunnerHandle;
  readonly startedAt: RunningFerret['startedAt'];
  readonly harness: string;
  readonly permissions: 'ask' | 'allow-once';
  /** A live rebuilt from a run file at the join: its mode is asked of the harness NOW, never read from the file. */
  readonly fromRun: boolean;
  child: AgentPeer | undefined;
  /** A held agent: its child, and the steps (records and run changes) that go into its journal one commit at a time. */
  keeper: HeldAgentChild | undefined;
  readonly steps: RunSteps | undefined;
  /** Where the block being merged began in the agent's output: the saved place never passes it. */
  mergeFrom: { readonly block: number; readonly at: number } | undefined;
  /** The agent said something (an update, or the prompt's answer) since this life joined. */
  sign: boolean;
  sessionId: string | undefined;
  transcript: string | undefined;
  view: SessionView;
  /** The line of questions the agent asked and nobody has answered (one card at a time, 16 at most). */
  readonly desk: AskDesk;
  /** How many extension requests (`request()`) to this agent are waiting for an answer now. */
  extensionsInFlight: number;
  /** Masks the values this agent was handed (R5) in everything the runner writes from what the agent says. */
  readonly scrub: Scrubber;
  readonly correlateTool: (id: string) => string;
  readonly queue: string[];
  /**
   * The send id of each held message, aligned to the END of `queue` (a queue read from a saved run has the words alone: those have no
   * id). Only the ids are ever told to the ledger ({@link AcpRunner.neverSent}); the words are never a key.
   */
  readonly heldIds: (string | undefined)[];
  /**
   * The send id of the message that has left the queue and is being written (`#startPrompt` to the first byte), if it came with one. A Stop
   * that comes before the first byte gives that message up, and its id is then told as never sent. Cleared as the first byte goes.
   */
  leavingId: string | undefined;
  /**
   * From the first moment of a Stop (`#endAgent`): the agent is being ended, so NOTHING more is begun or taken. A held message that
   * was never sent must never be sent into a session that is closing (it would be written as read and never arrive).
   */
  ending: boolean;
  /** What was refused by the work rule in this prompt: when it ends with the rule still unmet, the ferret is told once, in a prompt of its own. */
  refused: readonly HandOver[] | undefined;
  /** Nothing is told by itself until the next prompt: the one running now is that telling, or a person pressed Stop. */
  told: boolean;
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
/** How many of the newest unsent words are remembered for each ferret. */
const UNSENT_KEPT = 100;

const notReady = (why: 'busy' | 'dialog' | 'exited'): Error =>
  Object.assign(new Error(`the agent is not ready: ${why}`), { deliveryFailure: { kind: 'not_ready', why } });

/** Stands before a prompt that Ferretry itself sends, as before every message that is not the owner's. */
const OUR_WORD = '[message from Ferretry, not from the owner]';

/** A block of a prompt for the agent alone: a person's words are never mixed with it. */
const forAgentOnly = (text: string) =>
  ({
    type: 'text',
    text: `<system-reminder>\n${text}\n</system-reminder>`,
    annotations: { audience: ['assistant'] },
  }) as const;

/** What a call asks to run, when it hands work over: read off the command an agent names in its input. */
const handOversOf = (params: PermissionParams): readonly HandOver[] => {
  const input = params.toolCall.rawInput;
  if (typeof input !== 'object' || input === null) return [];
  const { command, cmd } = input as { readonly command?: unknown; readonly cmd?: unknown };
  const said = command ?? cmd;
  if (typeof said === 'string') return handsOver(said);
  return Array.isArray(said) && said.every(word => typeof word === 'string')
    ? handsOver(said as readonly string[])
    : [];
};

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
  /** The harnesses' own answer to "ask or allow once", read at the moment a question comes, for an agent that was joined again. */
  readonly #modes = new Map<string, (ferret: string) => 'ask' | 'allow-once'>();

  /**
   * The send ids of the messages this runner took into its own queue (`queue()` answered held) and let go UNSENT because the agent ended: a
   * Stop, or an agent that died. A message without an id is never noted (the words are no key: 'go on' is said twice). The newest
   * {@link UNSENT_KEPT} per ferret, kept for this process (a late question must not get false); not removed when asked, only when the same id is
   * taken again. The ledger of the Mailbox asks ({@link AcpRunner.neverSent}) after the handle is gone.
   */
  readonly #unsent = new Map<FerretId, string[]>();

  readonly #held: HeldJoins;
  /** How far each held agent's output has been given back to the disk. */
  readonly #erased = new WeakMap<Live, number>();

  constructor(private readonly deps: AcpDeps) {
    this.#held = new HeldJoins(deps, {
      events: live => this.#events(live),
      askPorts: live => this.#askPorts(live),
      commitFailed: (ferret, error) => this.#commitFailed(ferret, error),
      stepEnd: async (live, line) => await this.#stepEnd(live, line),
      register: live => {
        this.#owned.add(live);
        this.#byHandle.set(live.handle, live);
        this.#byFerret.set(live.ferret, live);
      },
      resumePrompt: async (live, keeper, id) => await this.#resumePrompt(live, keeper, id),
      unsure: live => this.#unsure(live),
      startPrompt: (live, text) => this.#startPrompt(live, text),
    });
  }

  /** Boot: every run on the disk is joined (each ferret's doors wait for its own join, and for no other). */
  boot(): void {
    this.#held.boot();
  }

  /** A harness says how its ferrets' questions are met (a function read NOW, so a changed setting counts); none said, they are asked. */
  permissionsFor(harness: string, resolve: (ferret: string) => 'ask' | 'allow-once'): void {
    this.#modes.set(harness, resolve);
  }

  #modeOf(live: Live): 'ask' | 'allow-once' {
    return live.fromRun ? (this.#modes.get(live.harness)?.(live.ferret) ?? 'ask') : live.permissions;
  }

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
    this.#reaped ??= (async () => {
      // The runs on the disk are joined, never ended here. A list that fails is NOT "no runs": nothing is ended on that guess, and no
      // ferret is called gone (see `#unlisted`).
      const kept = this.deps.held === undefined ? [] : await this.deps.held.journals.list().catch(() => undefined);
      if (kept === undefined) {
        this.#held.unlisted = true;
        this.#reaped = undefined;
        return;
      }
      this.#held.unlisted = false;
      const ferrets = await this.deps.children.reap(new Set(kept));
      for (const ferret of ferrets) this.#leftovers.add(ferret);
      if (ferrets.length > 0)
        this.deps.log.warn('ACP agents the previous daemon left running were stopped', { count: ferrets.length });
    })().catch(() => undefined);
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
    await this.#held.ready(spec.ferret);
    // A held agent that could not be proved gone: nothing is started beside it.
    if (this.#held.stuck.has(spec.ferret) || this.#held.unlisted) return err('failed');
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
    oldWay = false,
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
    if (this.#held.unlisted) await this.reap();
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
    // The agent lives in a holder of its own where this host can hold pipes (it then outlives the daemon); the daemon's own child only
    // where held pipes answer `unsupported` or `no-erase`. Any other refusal starts nothing at all.
    // Only an agent whose harness says it was tried that way (`runsOn`) is held; every other stays a child of the daemon, as before.
    const pipes = oldWay || launch.data.runsOn !== true ? undefined : this.deps.held?.pipes();
    let pipe: HeldPipe | undefined;
    if (pipes?.supported === true) {
      const argv: readonly [string, ...string[]] = [program as string, ...args];
      const launched = await pipes
        .launch({
          ferret: spec.ferret,
          cwd: entryLaunch?.descriptor.cwd ?? spec.cwd,
          command: argv,
          env: entryLaunch?.descriptor.env ?? spec.env,
        })
        .catch(() => undefined);
      if (launched?.ok === true) pipe = launched.value;
      else if (launched === undefined || (launched.error !== 'unsupported' && launched.error !== 'no-erase')) {
        log.warn('a held ACP agent could not be started', { ferret: spec.ferret });
        return err('unavailable');
      } else
        log.info('an ACP agent cannot be held here, so a restart cuts its turn', {
          ferret: spec.ferret,
          why: launched.error,
        });
    }
    let handle: ChildHandle | undefined;
    if (pipe === undefined) {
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
    }
    const startedMs = this.deps.clock.nowMs();
    let end: () => void = () => undefined;
    const live: Live = {
      ferret: spec.ferret,
      handle: `acp:${spec.ferret}:${(pipe ?? (handle as ChildHandle)).pid}:${startedMs}` as RunnerHandle,
      startedAt: clock.now(),
      harness: spec.harness ?? 'acp',
      permissions: launch.data.permissions,
      fromRun: false,
      child: undefined,
      keeper: undefined,
      steps: pipe === undefined ? undefined : new RunSteps(error => this.#commitFailed(spec.ferret, error)),
      mergeFrom: undefined,
      sign: false,
      sessionId: undefined,
      transcript: undefined,
      view: FRESH_VIEW,
      desk: new AskDesk(this.#askPorts(() => live)),
      extensionsInFlight: 0,
      scrub: scrubber(secretValues(opened.value)),
      correlateTool: toolIds.correlate,
      queue: [],
      heldIds: [],
      leavingId: undefined,
      ending: false,
      refused: undefined,
      told: false,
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
    if (pipe !== undefined) live.keeper = new HeldAgentChild(pipe, this.#events(live), clock, 1, 0);
    live.child = live.keeper ?? new AgentChild(handle as ChildHandle, this.#events(live), clock);
    const child = live.child;
    await this.deps.children.record(spec.ferret, child.pid);
    await this.deps.ends?.began(spec.ferret, { pid: child.pid, command: placedCommand }).catch(() => undefined);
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
    if (live.keeper !== undefined && pipe !== undefined) {
      // The handshake is done and the agent has heard no prompt: the run file goes in now, with the place the handshake reached.
      const ran = await this.#openRun(live, live.keeper, pipe, secretValues(opened.value));
      if (ran === 'unavailable') {
        // No run file can be written: this agent is ended and started again the old way (it has heard nothing yet).
        const stopped = await pipe.stop().catch(() => undefined);
        if (stopped?.ok !== true) {
          // Not proved gone: nothing is started beside it, and the record of its pid stays.
          this.#held.stuck.set(spec.ferret, undefined);
          return err('failed');
        }
        this.#owned.delete(live);
        void this.deps.children.retire(spec.ferret, pipe.pid);
        return await this.#launchOnce(spec, conversation, used, true);
      }
    }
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

  /**
   * A start that did not come up: the child is ended with all it started already, and the reason is the method and an error CODE, never the
   * agent's words.
   */
  async #failed(
    live: Live,
    method: string,
    failure: { readonly kind: string; readonly code?: number },
  ): Promise<Result<RunningFerret, StartRefusal>> {
    this.deps.log.warn('an ACP agent did not come up', {
      ferret: live.ferret,
      method,
      failure: failure.kind,
      // An agent picks its own numbers: only a code the protocol defines is named, so none can carry a value Ferretry handed it.
      ...(failure.code === undefined ? {} : { code: codeLabel(failure.code) }),
    });
    const { child } = live;
    await this.#endAll(live.ferret, async () => child?.kill('SIGKILL')).catch(() => {
      this.deps.log.warn('not all that an ACP agent started was ended with it', { ferret: live.ferret });
      child?.kill('SIGKILL');
    });
    return err('failed');
  }

  // ── held agents: the run and the join ───────────────────────────────────────────────────────────────────────────

  /** The run file of a held agent, made after its handshake and before it hears its first prompt. */
  async #openRun(
    live: Live,
    keeper: HeldAgentChild,
    pipe: HeldPipe,
    secrets: readonly string[],
  ): Promise<'ok' | 'unavailable'> {
    const journals = this.deps.held?.journals;
    const steps = live.steps;
    if (
      journals === undefined ||
      steps === undefined ||
      live.sessionId === undefined ||
      live.transcript === undefined
    ) {
      keeper.release();
      return 'unavailable';
    }
    // Nothing more is read until the run exists; the records of the handshake wait in the steps and go in with the first commit.
    const place = keeper.hold();
    const run: AcpRun = {
      v: 1,
      generation: pipe.generation,
      pid: pipe.pid,
      start: pipe.start,
      handle: live.handle,
      startedAt: live.startedAt as string,
      harness: live.harness,
      sessionId: live.sessionId,
      transcript: live.transcript,
      life: 1,
      place,
      asks: [],
      queue: [],
    };
    if (!runFits(run)) {
      keeper.release();
      return 'unavailable';
    }
    const journal = await journals.create(run, secrets).catch(() => 'unavailable' as const);
    if (journal === 'unavailable') {
      keeper.release();
      return 'unavailable';
    }
    steps.attach(journal);
    keeper.steps(
      line => this.#stepEnd(live, line),
      () => live.steps?.gather(true),
    );
    keeper.release();
    return 'ok';
  }

  /**
   * One line of the agent is done (its events are folded): ONE commit with all its records and the new place. The place is the end of
   * the line, or the start of the message still being merged, so a restart reads that message again from its first word. A line that
   * makes no record and moves nothing makes no commit. A question closes the message that was merging, in this same step.
   */
  async #stepEnd(live: Live, line: HeldLine): Promise<void> {
    const steps = live.steps;
    if (steps === undefined) return;
    // A word of this line that closes a card goes through the desk's own chain: its commit (with the place) is made before this one.
    await live.desk.settled();
    const place = placeBehind(live, line);
    if (steps.run !== undefined && steps.run.place !== place) steps.change(run => ({ ...run, place }));
    steps.gather(false);
    await steps.commit();
    giveBack(live, this.#erased);
  }

  /** A run that cannot be saved must never hang its agent: it is ended, exactly this one, and the conversation is resumed. */
  #commitFailed(ferret: FerretId, _error?: unknown): void {
    this.deps.log.warn("a held ACP agent's step could not be saved, so it was ended", { ferret });
    for (const live of this.#owned) if (live.ferret === ferret) live.keeper?.kill('SIGKILL');
  }

  /** The queue of prompts that wait is part of the run: saved before the caller is told it is held. */
  async #saveQueue(live: Live): Promise<void> {
    const steps = live.steps;
    if (steps === undefined) return;
    const queue = [...live.queue];
    steps.change(run => ({ ...run, queue }));
    await steps.commit().catch(() => this.#commitFailed(live.ferret));
  }

  async #resumePrompt(live: Live, keeper: HeldAgentChild, id: number): Promise<void> {
    await this.#afterPrompt(live, await keeper.expect(id, result => this.#promptEnded(live, result)));
  }

  /** A prompt the old daemon had open shows no sign: said once, never sent again; one too big to be sure is cut and resumed. */
  #unsure(live: Live): void {
    const prompt = live.steps?.run?.prompt;
    if (prompt === undefined || prompt.heard === true || live.sign || live.view.phase !== 'busy' || this.#closing)
      return;
    const at = this.deps.clock.now();
    if (prompt.bytes > BIG_PROMPT_BYTES) {
      this.#record(live, { t: 'error', at, message: SAID.cut });
      live.keeper?.kill('SIGKILL');
      return;
    }
    if (prompt.sent) return;
    this.#record(live, { t: 'error', at, message: SAID.unsure });
    this.#record(live, { t: 'prompt-ended', at, cause: 'agent-error' });
    live.steps?.change(withoutPrompt);
    void this.#afterPrompt(live, err({ kind: 'timeout' }));
  }

  // ── what the agent says ─────────────────────────────────────────────────────────────────────────────────────────

  #events(live: Live) {
    return {
      request: (id: string | number, method: string, params: unknown) => this.#onRequest(live, id, method, params),
      notification: (method: string, params: unknown) => this.#onNotification(live, method, params),
      fault: (fault: string) =>
        this.deps.log.warn('an ACP agent wrote a bad frame and was ended', { ferret: live.ferret, fault }),
      exit: (status: number | undefined, reason?: 'too-much-unread' | 'nobody-came') => {
        live.exit = status === undefined ? {} : { status };
        // An agent that dies by itself with words still held: they were never sent either. (A daemon letting go keeps them in the saved run.)
        if (!this.#closing && !live.ending) this.#noteUnsent(live.ferret, this.#idsOfHeld(live));
        live.desk.closeAll();
        // A holder that ended its agent says so, in plain words: the end is never put down to a restart.
        if (reason !== undefined)
          this.#record(live, { t: 'error', at: this.deps.clock.now(), message: SAID.reasons[reason] });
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

  #onRequest(live: Live, id: string | number, method: string, params: unknown): Promise<void> {
    return live.desk.request(id, method, params);
  }

  /** What the line of questions needs of this agent: its records, its answers, its masker and what is true of it now. */
  #askPorts(live: () => Live): AskDeskPorts {
    const { clock, log } = this.deps;
    return {
      // The old way keeps no run file: a step is its record.
      // A held run: the records of the event and the new line of questions are ONE commit; a rejection means nothing was committed.
      step: async (event, line, own) => {
        const now = live();
        if (event !== undefined) this.#record(now, event);
        if (now.steps === undefined) return;
        // The place goes with the commit by what the line in hand is (see `placeForDesk`), never behind a question with no card yet, and it
        // never goes back (a tap chained behind a question's own commit runs before the reader has moved on).
        const place = placeForDesk(now, own === true);
        now.steps.change(run => ({ ...run, asks: line.all(), place: placeNotBack(run.place, place) }));
        await now.steps.commit();
      },
      respond: (rpcId, result) => live().child?.respond(rpcId, result) ?? false,
      respondError: (rpcId, code, message) => live().child?.respondError(rpcId, code, message) ?? false,
      rule: params => {
        const acts = handOversOf(params);
        const { rule } = this.deps;
        if (acts.length === 0 || rule === undefined) return undefined;
        const now = live();
        return rule.handOver(now.ferret, acts).then(
          refusal => {
            if (refusal !== undefined) now.refused = acts;
            return refusal;
          },
          () => undefined,
        );
      },
      hold: async (rpcId, params) =>
        await this.deps.redaction.read(scope =>
          holdRequest(
            rpcId,
            randomBytes(8).toString('hex'),
            params,
            live().harness,
            text => scope.text(live().scrub.text(text)),
            live().correlateTool(params.toolCall.toolCallId),
          ),
        ),
      now: () => ({
        at: clock.now(),
        starting: live().starting,
        exited: live().view.phase === 'exited',
        sessionId: live().sessionId,
        permissions: this.#modeOf(live()),
        extensionsInFlight: live().extensionsInFlight,
      }),
      audit: ({ requestId }) => this.deps.audit?.({ ferret: live().ferret, requestId }),
      log,
    };
  }

  #onNotification(live: Live, method: string, params: unknown): void {
    if (method !== 'session/update') return;
    if (live.replaying) {
      live.replayed += 1;
      return;
    }
    const envelope = UpdateParamsSchema.safeParse(params);
    if (!envelope.success || envelope.data.sessionId !== live.sessionId) return;
    // Only words of WORK are a sign: an agent sends its commands, mode and usage by itself, before it has read any prompt.
    const spoken = WORK_UPDATES.has((envelope.data.update as { sessionUpdate?: string }).sessionUpdate ?? '');
    if (spoken) live.sign = true;
    // The agent has spoken since the prompt: the run remembers it (in this line's own commit), so no restart ever doubts the prompt again.
    if (spoken)
      live.steps?.change(run =>
        run.prompt === undefined || run.prompt.heard === true
          ? run
          : { ...run, prompt: { ...run.prompt, heard: true } },
      );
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
    let wentOn: (() => void) | undefined;
    if (update.success) {
      const opaque =
        'toolCallId' in update.data && typeof update.data.toolCallId === 'string'
          ? live.correlateTool(update.data.toolCallId)
          : undefined;
      if (opaque !== undefined) wentOn = () => live.desk.wentOn(opaque, (update.data as { status?: string }).status);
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
    // A word of the tool that closes a card comes AFTER the line's own records: the desk's step then holds them all and the place.
    wentOn?.();
  }

  #record(live: Live, event: SessionEvent): void {
    const next = reduce(live.view, event);
    live.view = next.view;
    if (live.transcript !== undefined && next.records.length > 0) {
      const records = next.records.map(record => {
        const masked = live.scrub.record(record);
        return 'id' in record ? ({ ...masked, id: record.id } as typeof record) : masked;
      });
      if (live.steps === undefined) void this.deps.transcripts.append(live.transcript, records);
      else live.steps.add(records);
    }
  }

  // ── prompts ─────────────────────────────────────────────────────────────────────────────────────────────────────

  #startPrompt(live: Live, text: string, sendId?: string): void {
    live.leavingId = sendId;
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
      if (live.transcript !== undefined && live.steps === undefined)
        await bounded(this.deps.transcripts.settled(live.transcript), clock, SETTLE_WRITES_MS);
      // A held agent: its last records and the run are one commit, and only then is the run over.
      const steps = live.steps;
      if (steps !== undefined)
        await bounded(
          steps
            .commit()
            .then(async () => await steps.journal?.end())
            .catch(() => undefined),
          clock,
          SETTLE_WRITES_MS,
        );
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
  async #prompt(live: Live, text: string, ours = false): Promise<void> {
    const child = live.child;
    if (child === undefined || live.sessionId === undefined) return;
    // A new prompt ends whatever a restart cut off: the cached reading of it goes with it.
    this.#interrupts.delete(live.ferret);
    live.refused = undefined;
    live.told = ours;
    this.#record(live, { t: 'prompt-begun', at: this.deps.clock.now() });
    // `sending` stays set until the prompt is WRITTEN (or given up): a Stop in between waits for it and cancels after, never before.
    let wrote: () => void = () => undefined;
    const sending = new Promise<void>(resolve => {
      wrote = () => {
        if (live.sending === sending) live.sending = undefined;
        resolve();
      };
    });
    live.sending = sending;
    try {
      return await this.#promptSent(live, text, wrote);
    } finally {
      wrote();
    }
  }

  async #promptSent(live: Live, text: string, wrote: () => void): Promise<void> {
    const child = live.child;
    if (child === undefined || live.sessionId === undefined) return;
    // Written BEFORE the prompt is sent: a restart that cuts this turn off finds it, however long the transcript has grown.
    if (live.transcript !== undefined)
      await this.deps.pending.mark(live.ferret, live.transcript, this.deps.clock.now());
    // A Stop may have come while the marker was kept: nothing is written into a session that is being closed (an agent that is already
    // gone is another case: the send then fails as it always did, and that failure is what ends the turn).
    const stopped = async (): Promise<boolean> => {
      if (!live.ending || live.view.phase === 'exited') return false;
      // A message that left the queue but was never written is given up here: the runner knows it never reached the agent, so it says so.
      if (live.leavingId !== undefined) this.#noteUnsent(live.ferret, [live.leavingId]);
      live.leavingId = undefined;
      await this.deps.pending.clear(live.ferret);
      return true;
    };
    if (await stopped()) return;
    // Asked as the prompt goes, a held one too: what was true when it was queued may be settled since. Only the person's words are kept
    // and recorded; the word beside them is for the agent alone, a block of its own that says so (ACP's `annotations.audience`). A command
    // of the agent's own ("/compact") goes alone: a word behind it could be read as its argument.
    const alone = live.told || text.trimStart().startsWith('/');
    const note = alone ? undefined : await this.deps.rule?.note(live.ferret).catch(() => undefined);
    if (await stopped()) return;
    const params = {
      sessionId: live.sessionId,
      prompt: [{ type: 'text', text }, ...(note === undefined ? [] : [forAgentOnly(note)])],
    };
    // A held agent: the run says "a prompt of this number and size is on its way" BEFORE a byte of it is written.
    const id = live.keeper?.nextId();
    if (live.steps !== undefined && id !== undefined) {
      const at = this.deps.clock.now();
      const bytes = Buffer.byteLength(encodeRequest(id, 'session/prompt', params));
      live.steps.change(run => ({ ...run, prompt: { id, at, bytes, sent: false }, queue: [...live.queue] }));
      if (
        !(await live.steps.commit().then(
          () => true,
          () => false,
        ))
      )
        return this.#commitFailed(live.ferret);
    }
    // The last look before the first byte: a Stop that came while the run was saved sends nothing.
    if (await stopped()) return;
    const answered = await child.call(
      'session/prompt',
      params,
      undefined,
      () => {
        this.#record(live, { t: 'prompt-sent', text, at: this.deps.clock.now() });
        live.leavingId = undefined;
        wrote();
        live.steps?.change(run => (run.prompt === undefined ? run : { ...run, prompt: { ...run.prompt, sent: true } }));
      },
      id,
      result => this.#promptEnded(live, result),
    );
    await this.#afterPrompt(live, answered);
  }

  /**
   * The agent's answer to a prompt, as records: run INSIDE the step that read it, so the end of the turn and the place behind its
   * line are one commit. The daemon going down is not the agent's end: the turn stays pending, to be said after the restart. A held
   * run answers a prompt once: after the saved prompt is gone (said "not sure it arrived"), a late answer to it is nothing.
   */
  #promptEnded(live: Live, answered: Result<unknown, ChildFailure>): void {
    // A held agent that answers while the daemon lets go still has its answer written down: the place behind it moves.
    if (this.#closing && live.steps === undefined) return;
    if (live.steps?.run !== undefined && live.steps.run.prompt === undefined) return;
    live.sign = true;
    const at = this.deps.clock.now();
    live.desk.closeAll();
    if (!answered.ok) {
      const exited = answered.error.kind === 'exited';
      if (!exited)
        this.#record(live, {
          t: 'error',
          at,
          message: `the agent reported an error (${answered.error.kind === 'error' ? codeLabel(answered.error.code) : answered.error.kind})`,
        });
      this.#record(live, { t: 'prompt-ended', at, cause: exited ? 'agent-exited' : 'agent-error' });
    } else {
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
    }
    live.steps?.change(withoutPrompt);
  }

  /** After a prompt's end: its pending-turn marker goes, and the next held prompt (if the agent is still there) begins. */
  async #afterPrompt(live: Live, answered: Result<unknown, ChildFailure>): Promise<void> {
    if (this.#closing) return;
    // The turn's pending marker goes whatever ended it: a turn a person stopped is no cut-off turn to be said at the next start.
    await this.deps.pending.clear(live.ferret);
    // The agent is being ended (a Stop): the turn that just ended begins nothing, and what was held was already given back.
    if (live.ending) return;
    if (!answered.ok) return;
    live.leavingId = undefined;
    const next = live.queue.shift();
    const nextId = live.heldIds.shift();
    if (next !== undefined && live.view.phase === 'idle') {
      live.leavingId = nextId;
      return await this.#prompt(live, next);
    }
    const { refused } = live;
    live.refused = undefined;
    // Some agents tell their model only that a call was refused. One that ended its prompt with the rule still unmet hears why, once; a
    // Stop, or a person's next prompt, says nothing more: the word beside that prompt says it.
    const ended = PromptResultSchema.safeParse(answered.value);
    if (refused === undefined || live.told || !ended.success || ended.data.stopReason === 'cancelled') return;
    const word = await this.deps.rule?.handOver(live.ferret, refused).catch(() => undefined);
    // Looked at once more right before: a Stop, a delivery or an end may have come while the rule was read.
    if (word === undefined || live.told || this.#closing || live.view.phase !== 'idle') return;
    if (live.delivering || live.configuring || live.queue.length > 0) return;
    await this.#prompt(live, `${OUR_WORD}\n${word}`, true);
  }

  async deliver(handle: RunnerHandle, delivery: RunnerDelivery, ferret?: FerretId): Promise<DeliveryOutcome> {
    await this.#held.ready(handle);
    // The daemon is letting go: no new prompt starts now, so Mailbox keeps the message.
    if (this.#closing) throw notReady('busy');
    const live = this.#liveOf(handle, ferret);
    if (live === undefined) throw notReady('exited');
    if (live.ending) throw notReady('exited');
    if (live.view.phase === 'busy' || live.configuring) throw notReady('busy');
    if (live.desk.head !== undefined) throw notReady('dialog');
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

  async queue(
    handle: RunnerHandle,
    text: string,
    ferret?: FerretId,
    options?: RunnerQueueOptions,
  ): Promise<QueueOutcome> {
    await this.#held.ready(handle);
    if (this.#closing) throw notReady('busy');
    const live = this.#liveOf(handle, ferret);
    if (live === undefined || live.ending) throw notReady('exited');
    const idle = (): boolean => live.view.phase === 'idle' && live.desk.head === undefined && !live.configuring;
    if (
      !idle() &&
      (live.queue.length >= MAX_QUEUED_PROMPTS || (live.steps !== undefined && !queueHasRoom(live.queue, text)))
    )
      throw notReady('busy');
    if (options?.beforeWrite !== undefined) {
      // As in `deliver`: under way before the caller's last step, so nothing is refused after it.
      live.delivering = true;
      try {
        await options.beforeWrite();
      } finally {
        live.delivering = false;
      }
    }
    if (options?.sendId !== undefined) this.#forgetUnsent(live.ferret, options.sendId);
    if (idle()) {
      this.#startPrompt(live, text, options?.sendId);
      return 'left';
    }
    this.#hold(live, text, options?.sendId);
    await this.#saveQueue(live);
    return 'held';
  }

  async send(ferret: string, text: string, sendId?: string): Promise<AcpSendOutcome> {
    await this.#held.ready(ferret);
    if (this.#closing) return 'unavailable';
    // The same send taken anew: what was noted about its earlier life is no longer true.
    if (sendId !== undefined) this.#forgetUnsent(ferret as FerretId, sendId);
    const live = this.#byFerret.get(ferret as FerretId);
    if (live === undefined || live.view.phase === 'exited' || live.ending) return 'unavailable';
    if (live.view.phase === 'idle' && live.desk.head === undefined && !live.configuring) {
      this.#startPrompt(live, text, sendId);
      return 'handed';
    }
    if (live.queue.length >= MAX_QUEUED_PROMPTS || (live.steps !== undefined && !queueHasRoom(live.queue, text)))
      return 'unavailable';
    this.#hold(live, text, sendId);
    await this.#saveQueue(live);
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
      live.desk.extensionEnded();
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
   * Sets options on the ferret's LIVE session, one `session/set_config_option` per option, between turns only. `busy` (nothing sent) while a
   * turn runs, a prompt is held or being written, or the agent waits for an answer. What counts afterwards is what the AGENT returns as
   * current: an option it does not report is absent from `confirmed`, never filled in from the request. A call the agent answers with an
   * error (or does not know) is `refused`, even when an earlier option of the same change was already taken (the caller reads the model
   * the agent now runs from `agentModels`, which is updated from what each answer reported).
   */
  async setOptions(ferret: string, options: AcpConfig): Promise<AcpSetOutcome> {
    // A ferret just being joined after a restart is looked at like every other door: not "unavailable" for an agent that is alive.
    await this.#held.ready(ferret);
    if (this.#closing) return { kind: 'busy' };
    const live = this.#byFerret.get(ferret as FerretId);
    const child = live?.child;
    if (live === undefined && (this.#held.stuck.has(ferret as FerretId) || this.#held.unlisted))
      return { kind: 'busy' };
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
          // The daemon is letting go while the agent had not answered: not a refusal (Ferrets would restart the ferret with the new
          // model in a daemon that is just going, and end the very agent that should outlive it).
          if (this.#closing) return { kind: 'busy' };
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
        live.desk.head === undefined &&
        live.prompting === undefined &&
        !live.ending &&
        !this.#closing
      ) {
        // The same start as after a prompt: the prompt's own step saves the queue without this message in the same commit as the prompt.
        const next = live.queue.shift();
        const nextId = live.heldIds.shift();
        if (next !== undefined) this.#startPrompt(live, next, nextId);
      }
    }
  }

  agentModels(ferret: string): AcpModels | undefined {
    return this.#byFerret.get(ferret as FerretId)?.models;
  }

  async session(ferret: string): Promise<string | undefined> {
    await this.#held.ready(ferret);
    return this.#byFerret.get(ferret as FerretId)?.sessionId;
  }

  async recordFile(ferret: string): Promise<string | undefined> {
    await this.#held.ready(ferret);
    // The open session's file, never the one written last while a session is open: a late write into an older one would move
    // the Tail to it and back.
    const name =
      this.#byFerret.get(ferret as FerretId)?.transcript ?? (await this.deps.transcripts.latest(ferret as FerretId));
    return name === undefined ? undefined : this.deps.transcripts.fileOf(name);
  }

  async records(ferret: string, limit: number): Promise<readonly AcpRecord[]> {
    await this.#held.ready(ferret);
    const live = this.#byFerret.get(ferret as FerretId);
    const name = live?.transcript ?? (await this.deps.transcripts.latest(ferret as FerretId));
    return name === undefined ? [] : await this.deps.transcripts.shown(name, limit);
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

  /**
   * Whether this runner took the message of this send id into its own queue and let it go unsent because the agent ended. True ONLY then:
   * every doubt (an id it never held, a message with no id, a restarted daemon that no longer knows) is false, and the page then says
   * "may have arrived".
   */
  async neverSent(ferret: FerretId, sendId: string): Promise<boolean> {
    return this.#unsent.get(ferret)?.includes(sendId) ?? false;
  }

  /** Held, with its id (if it came with one): the id list always ends where the queue does. */
  #hold(live: Live, text: string, sendId: string | undefined): void {
    while (live.heldIds.length < live.queue.length) live.heldIds.unshift(undefined);
    live.queue.push(text);
    live.heldIds.push(sendId);
  }

  /** The ids of what is held now: the messages read from a saved run have the words alone, so none. */
  #idsOfHeld(live: Live): string[] {
    const first = live.queue.length - live.heldIds.length;
    return live.heldIds.flatMap((id, at) => (id === undefined || at + first < 0 ? [] : [id]));
  }

  /** The same id taken anew (Send again after a Resume): the old note goes, else the message that really waits would be called never sent. */
  #forgetUnsent(ferret: FerretId, sendId: string): void {
    const noted = this.#unsent.get(ferret);
    if (noted?.includes(sendId) === true)
      this.#unsent.set(
        ferret,
        noted.filter(one => one !== sendId),
      );
  }

  #noteUnsent(ferret: FerretId, ids: readonly string[]): void {
    if (ids.length === 0) return;
    this.#unsent.set(ferret, [...(this.#unsent.get(ferret) ?? []), ...ids].slice(-UNSENT_KEPT));
  }

  async stopTurn(handle: RunnerHandle, stop: RunnerStop, ferret?: FerretId): Promise<RunnerStopOutcome> {
    await this.#held.ready(handle);
    const live = this.#liveOf(handle, ferret);
    if (live === undefined) throw notReady('exited');
    const working = live.view.phase === 'busy';
    if (!shouldPressStopKey(working, stop)) return { pressed: false, working };
    this.#cancel(live);
    return { pressed: true, working: live.view.phase === 'busy' };
  }

  /** `session/cancel`; a request still held is answered cancelled, as the protocol requires. */
  #cancel(live: Live): void {
    // A person stopped it: whatever way the agent ends this turn, Ferretry sends nothing after it by itself.
    live.refused = undefined;
    live.told = true;
    if (live.sending !== undefined) {
      void live.sending.then(() => this.#cancel(live));
      return;
    }
    live.desk.cancelAll();
    live.child?.notify('session/cancel', { sessionId: live.sessionId });
  }

  async answerRequest(
    handle: RunnerHandle,
    requestId: string,
    answer: RunnerRequestAnswer,
    ferret?: FerretId,
  ): Promise<RunnerRequestOutcome> {
    await this.#held.ready(handle);
    const live = this.#liveOf(handle, ferret);
    return live === undefined ? 'gone' : await live.desk.answer(requestId, answer);
  }

  async signal(handle: RunnerHandle, signal: 'interrupt' | 'terminate', ferret?: FerretId): Promise<void> {
    await this.#held.ready(handle);
    const live = this.#liveOf(handle, ferret);
    if (live === undefined) return;
    // The runner's own interrupt is the protocol's cancel: no key exists here, and no signal that could end the agent.
    if (signal === 'interrupt') this.#cancel(live);
    else live.child?.kill('SIGTERM');
  }

  // ── stop, attach, the facts a turn watch reads ──────────────────────────────────────────────────────────────────

  async stop(handle: RunnerHandle, how: 'polite' | 'now', ferret?: FerretId): Promise<void> {
    await this.#held.ready(handle);
    const live = this.#byHandle.get(handle);
    const stuck = ferretOfHandle(handle);
    if (
      live === undefined &&
      stuck !== undefined &&
      this.#held.stuck.has(stuck) &&
      (ferret === undefined || ferret === stuck)
    ) {
      // Exactly this agent, proved by the holder; only then is it let go.
      await this.#endAll(stuck, async () => {
        if ((await endExact(this.deps.held?.pipes(), stuck)) === 'stuck')
          throw new Error('the agent could not be proved ended, so it was not stopped; it may still be running');
        await this.deps.held?.journals.forget(stuck).catch(() => undefined);
        this.#held.stuck.delete(stuck);
      });
      return;
    }
    const child = live?.child;
    if (live === undefined) {
      // The agent went while no daemon looked: nothing of it is left to end but what it started, in the group on record.
      const gone = ferretOfHandle(handle);
      if (
        gone !== undefined &&
        (ferret === undefined || ferret === gone) &&
        ![...this.#owned].some(one => one.ferret === gone)
      )
        await this.#endAll(gone, async () => undefined);
      return;
    }
    if (child === undefined || (ferret !== undefined && live.ferret !== ferret)) return;
    await this.#endAll(live.ferret, async () => await this.#endAgent(live, child, how));
    // A held agent that is still there was not proved ended: it stays named, and a second Stop tries again.
    if (live.keeper !== undefined && live.view.phase !== 'exited') return;
    this.#byHandle.delete(handle);
    if (this.#byFerret.get(live.ferret) === live) this.#byFerret.delete(live.ferret);
  }

  async noteStarted(ferret: FerretId): Promise<void> {
    await this.deps.ends?.noteStarted(ferret);
  }

  /** Ends the agent, and with it all it started. It throws when something still runs: the agent then stays named, for the next Stop. */
  async #endAll(ferret: FerretId, endAgent: () => Promise<void>): Promise<void> {
    if (this.deps.ends === undefined) await endAgent();
    else await this.deps.ends.end(ferret, endAgent);
  }

  /** The agent alone, politely or at once. */
  async #endAgent(live: Live, child: AgentPeer, how: 'polite' | 'now'): Promise<void> {
    const { clock } = this.deps;
    const exited = (): boolean => live.view.phase === 'exited';
    // FIRST, before the agent hears of the close: nothing held goes to it any more. The turn that is running ends (cancelled) and its
    // end begins nothing; what waited, in memory and in the saved run of a held agent, is emptied and never sent.
    live.ending = true;
    live.refused = undefined;
    live.told = true;
    // Noted in the same breath: the ledger looks as soon as it sees the stop. A held agent's SAVED queue counts as well.
    this.#noteUnsent(live.ferret, this.#idsOfHeld(live));
    live.queue.splice(0);
    live.heldIds.splice(0);
    if (live.steps !== undefined) {
      live.steps.change(run => ({ ...run, queue: [] }));
      await live.steps.commit().catch(() => this.#commitFailed(live.ferret));
    }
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
  }

  async attach(
    handle: RunnerHandle,
    _harness?: string,
    _reader?: HarnessScreenReader,
    ferret?: FerretId,
  ): Promise<Result<RunningFerret, AttachRefusal>> {
    await this.#held.ready(handle);
    const live = this.#byHandle.get(handle);
    // An agent that could not be joined is not "gone": it is named as it was, and only a stop (proved) ends it.
    const stuck = ferretOfHandle(handle);
    const saved = stuck === undefined ? undefined : this.#held.stuck.get(stuck);
    if (live === undefined && saved !== undefined && saved.handle === handle)
      return ok({ handle, pid: saved.pid, startedAt: saved.startedAt as RunningFerret['startedAt'] });
    // Stuck and its run unreadable: still not "gone" (only a proved stop ends it); it cannot be attached, either.
    if (live === undefined && stuck !== undefined && this.#held.stuck.has(stuck)) return err('unsupported');
    if (live === undefined || live.view.phase === 'exited' || live.child === undefined) return err('gone');
    if (ferret !== undefined && live.ferret !== ferret) return err('mismatch');
    return ok({ handle, pid: live.child.pid, startedAt: live.startedAt });
  }

  async alive(handle: RunnerHandle, ferret?: FerretId): Promise<boolean> {
    await this.#held.ready(handle);
    return this.#liveOf(handle, ferret) !== undefined;
  }

  /** Proved gone: this daemon holds no agent for the ferret at all (every child dies with the daemon). */
  async gone(ferret: FerretId): Promise<boolean> {
    await this.#held.ready(ferret);
    await this.reap();
    if (this.#held.unlisted) await this.reap();
    return !this.#byFerret.has(ferret) && !this.#held.stuck.has(ferret) && !this.#held.unlisted;
  }

  async exited(ferret: FerretId, handle: RunnerHandle): Promise<RunnerExit | undefined> {
    await this.#held.ready(handle);
    const live = this.#byFerret.get(ferret);
    return live !== undefined && live.handle === handle && live.view.phase === 'exited' ? (live.exit ?? {}) : undefined;
  }

  async identify(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerPaneIdentity | 'gone' | undefined> {
    await this.#held.ready(handle);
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
      live.desk.head !== undefined ||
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
    await this.#held.ready(handle);
    const live = this.#liveOf(handle, ferret);
    // An agent whose join or stop is not proved, or a run folder that cannot be read, is NEVER "gone" (undefined): a second agent
    // could be started beside a living one.
    if (live === undefined) return this.#held.stuck.has(ferret) || this.#held.unlisted ? 'busy' : undefined;
    return this.#occupied(live) ? 'busy' : 'idle';
  }

  async look(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerLook | undefined> {
    await this.#held.ready(handle);
    const live = this.#liveOf(handle, ferret);
    if (live === undefined) return undefined;
    return await this.deps.redaction.read(scope =>
      lookOf(
        live.view,
        live.desk.head,
        text => scope.text(live.scrub.text(text)),
        live.transcript === undefined ? undefined : this.deps.transcripts.failing(live.transcript),
      ),
    );
  }

  async observe(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerPaneObservation | undefined> {
    await this.#held.ready(handle);
    const live = this.#byHandle.get(handle);
    if (live === undefined || (ferret !== undefined && live.ferret !== ferret)) return undefined;
    return await this.deps.redaction.read(scope => ({
      ...observationOf(live.view, live.desk.head, text => scope.text(live.scrub.text(text))),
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
    await this.#held.ready(ferret);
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
    await this.#held.ready(ferret);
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
    // A held agent is let go, never ended: its last step is on the disk first (the journal writes through the transcripts).
    await Promise.all(
      [...this.#owned].filter(live => live.keeper !== undefined).map(async live => await this.#letGo(live)),
    );
    this.deps.transcripts.stop();
    // Every child of the daemon owned right now, one still starting included; a child already reaped is gone from the set and never signalled.
    const all = [...this.#owned].filter(live => live.keeper === undefined);
    for (const live of all) live.child?.kill('SIGKILL');
    await Promise.all(all.map(async live => await bounded(live.ended, this.deps.clock, TERM_GRACE_MS)));
  }

  /** Let go of a held agent: the step in hand is committed, the pipe is released (a line half written is said), the run is settled. */
  async #letGo(live: Live): Promise<void> {
    const { keeper, steps } = live;
    if (keeper === undefined || steps === undefined) return;
    const { clock } = this.deps;
    // A prompt on its way is written (or given up) first, as a Stop waits for it: never lost between its save and its write.
    if (live.sending !== undefined) await bounded(live.sending, clock, SETTLE_WRITES_MS);
    await bounded(
      steps.commit().catch(() => undefined),
      clock,
      SETTLE_WRITES_MS,
    );
    const left = await keeper.detach().catch(() => undefined);
    if (left === undefined || left.torn || left.unsent > 0)
      steps.change(run => (run.prompt === undefined ? run : { ...run, prompt: { ...run.prompt, sent: false } }));
    // A clean let-go (nothing torn, nothing unsent) means every byte of the prompt is in the pipe: it arrived.
    else
      steps.change(run =>
        run.prompt === undefined || !run.prompt.sent ? run : { ...run, prompt: { ...run.prompt, heard: true } },
      );
    await bounded(
      steps
        .commit()
        .then(async () => await steps.journal?.settled())
        .then(() => undefined)
        .catch(() => undefined),
      clock,
      SETTLE_WRITES_MS,
    );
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
