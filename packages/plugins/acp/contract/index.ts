import { definePort, defineState } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import { z } from 'zod';
import type { AcpHarnessDirectory } from './harness-entry.ts';

/** The plugin's id, and the key of its `runners` value. */
export const ACP = 'acp';

/** The Agent Client Protocol version this runner speaks (a subset of v1: sessions, prompts, updates, permissions). */
export const ACP_PROTOCOL_VERSION = 1;

// ─── limits ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The longest line an agent may write before the child is ended: a bound on what one frame can hold in memory. */
export const MAX_LINE_BYTES = 8 * 1024 * 1024;
/** Requests to the agent in flight at once; the next is refused, not queued. */
export const MAX_PENDING_REQUESTS = 64;
/** Prompts held behind the one running, per ferret. */
export const MAX_QUEUED_PROMPTS = 32;
/** `initialize` and `session/new` (or `resume`) must each answer within this, or the start fails. */
export const STARTUP_DEADLINE_MS = 60_000;
/** A polite stop: how long `session/close` and a closed stdin get, then SIGTERM, then SIGKILL. */
export const CLOSE_GRACE_MS = 10_000;
export const TERM_GRACE_MS = 5_000;
/** An agent whose stdout closed gets this long to exit by itself before it is killed: it can no longer speak. */
export const EOF_GRACE_MS = 1_000;
/** The largest number a token count or context size is kept as: an agent picks these numbers, so they are bounded, never stored as sent. */
export const MAX_COUNT = 2 ** 40;
/** The most of one tool's input or output kept in the transcript, in characters. */
export const MAX_TOOL_PAYLOAD = 16 * 1024;
/** The largest MCP App HTML an agent may store and the daemon serve (the MCP Apps host's own bound; the harness plugin re-exports it). */
export const MAX_APP_RESOURCE_BYTES = 2 * 1024 * 1024;

// ─── the JSON-RPC frames an agent writes (zod at the boundary: the child is untrusted) ────────────────────────────

const RpcId = z.union([z.string().min(1).max(200), z.number().int()]);

/** One line from the agent. Anything that is not exactly one of these ends the child. */
export const AgentFrameSchema = z.union([
  z.looseObject({
    jsonrpc: z.literal('2.0'),
    id: RpcId,
    method: z.string().min(1).max(200),
    params: z.unknown().optional(),
  }),
  z.looseObject({ jsonrpc: z.literal('2.0'), method: z.string().min(1).max(200), params: z.unknown().optional() }),
  z.looseObject({
    jsonrpc: z.literal('2.0'),
    id: RpcId,
    result: z.unknown().optional(),
    error: z.looseObject({ code: z.number().int(), message: z.string().optional() }).optional(),
  }),
]);
export type AgentFrame = z.infer<typeof AgentFrameSchema>;

const TextContent = z.looseObject({ type: z.literal('text'), text: z.string() });
const ToolStatus = z.enum(['pending', 'in_progress', 'completed', 'failed']);
const ToolKind = z.enum([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
]);

/** The `session/update` kinds this runner reads; any other kind is ignored, never guessed. */
export const SessionUpdateSchema = z.discriminatedUnion('sessionUpdate', [
  z.looseObject({ sessionUpdate: z.literal('agent_message_chunk'), content: TextContent }),
  z.looseObject({ sessionUpdate: z.literal('agent_thought_chunk'), content: TextContent }),
  z.looseObject({
    sessionUpdate: z.literal('tool_call'),
    toolCallId: z.string().min(1).max(200),
    title: z.string().max(2000).optional(),
    kind: ToolKind.optional().catch(undefined),
    status: ToolStatus.optional().catch(undefined),
    rawInput: z.unknown().optional(),
  }),
  z.looseObject({
    sessionUpdate: z.literal('tool_call_update'),
    toolCallId: z.string().min(1).max(200),
    title: z.string().max(2000).optional(),
    status: ToolStatus.optional().catch(undefined),
    rawOutput: z.unknown().optional(),
  }),
  z.looseObject({
    sessionUpdate: z.literal('usage_update'),
    used: z.number().nonnegative(),
    size: z.number().nonnegative(),
  }),
]);
export type SessionUpdate = z.infer<typeof SessionUpdateSchema>;

export const UpdateParamsSchema = z.looseObject({
  sessionId: z.string().min(1),
  update: z.looseObject({ sessionUpdate: z.string() }),
});

export const PermissionParamsSchema = z.looseObject({
  sessionId: z.string().min(1),
  toolCall: z.looseObject({
    toolCallId: z.string().min(1).max(200),
    title: z.string().max(2000).optional(),
    kind: ToolKind.optional().catch(undefined),
    rawInput: z.unknown().optional(),
  }),
  options: z
    .array(
      z.looseObject({
        optionId: z.string().min(1).max(200),
        name: z.string().min(1).max(300),
        kind: z.enum(['allow_once', 'allow_always', 'reject_once', 'reject_always']),
      }),
    )
    .min(1)
    .max(16)
    // A chosen option id must name exactly one one-time option: an offer that repeats an id is ambiguous and refused.
    .refine(options => new Set(options.map(option => option.optionId)).size === options.length),
});
export type PermissionParams = z.infer<typeof PermissionParamsSchema>;

export const PromptResultSchema = z.looseObject({
  stopReason: z.enum(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled']),
  usage: z
    .looseObject({
      inputTokens: z.number().nonnegative().optional(),
      outputTokens: z.number().nonnegative().optional(),
    })
    .optional(),
});
export const NewSessionResultSchema = z.looseObject({ sessionId: z.string().min(1).max(500) });

// ─── what the harness hands the runner (parsed again here: the runner never trusts its caller's shape) ───────────

const McpServerSchema = z.union([
  z.strictObject({
    name: z.string().min(1),
    command: z.string().min(1),
    args: z.array(z.string()),
    env: z.record(z.string(), z.string()),
  }),
  z.strictObject({
    name: z.string().min(1),
    type: z.enum(['http', 'sse']),
    url: z.string().min(1),
    headers: z.record(z.string(), z.string()),
  }),
]);

/** The closed list of option names a start sets and a live change may set (`session/set_config_option` `configId`). */
export const AcpConfigSchema = z.strictObject({
  model: z.string().min(1).optional(),
  reasoning_effort: z.string().min(1).optional(),
  thought_level: z.string().min(1).optional(),
  effortLevel: z.string().min(1).optional(),
});
export type AcpConfig = z.infer<typeof AcpConfigSchema>;

/** How a ferret's questions are met: each held for a person, only what looks risky (the harness says which), or none. */
export type AskMode = 'ask' | 'auto' | 'allow-once';
/**
 * The longer yes a person may give beside the one-time one: writing in this ONE project, for as long as this agent runs. `folder` is its real
 * place; `mark` tells it from any other that stands there later. The agent never learns of it: it is told "allow once" each time.
 */
export interface ChatYes {
  readonly folder: string;
  readonly mark: string;
}
/**
 * What a harness says of one call under `auto`: it goes, a person is asked and reads this sentence, or nobody needs to be asked: the ferret gets a
 * no with this sentence and does it in another way by itself.
 */
export type AutoSays =
  | { readonly goes: true }
  /** `chat`: the call does nothing else a person is asked about, so a yes for that project lets it go. */
  | { readonly asks: string; readonly chat?: ChatYes }
  | { readonly refuses: string };
export type AutoLook = (ferret: string, toolCall: Readonly<Record<string, unknown>>) => AutoSays | Promise<AutoSays>;

export const AcpLaunchSchema = z.strictObject({
  mcpServers: z.array(McpServerSchema).max(64),
  resume: z.enum(['session/resume', 'session/load']),
  permissions: z.enum(['ask', 'allow-once']),
  runsOn: z.boolean().optional(),
  config: AcpConfigSchema.optional(),
});

// ─── the transcript: Ferretry's own record of what an ACP ferret said and did (`acp-v1`) ──────────────────────────

const At = z.string().refine(value => Number.isFinite(Date.parse(value)));
/**
 * The position an agent gave an event in its session (`_meta["ferretry.dev"].seq`): monotonic, 1-based, never reused. A record
 * that carries one is identified by it, never by its content, so a re-sent event is dropped and never doubled. Optional on every
 * kind: an agent that sends none (dsh, OpenCode) is read exactly as before.
 */
export const Seq = z.number().int().min(1).max(MAX_COUNT);

/**
 * An MCP App a tool result named: the `ui://` resource the agent fetched and stored by its hash. Never the HTML itself (that is
 * served by the daemon on request, hash-checked), only what a chat needs to draw a frame and ask for the bytes. Owned here
 * because the runner records it; the harness plugin's contract re-exports it.
 */
export const AppRefSchema = z.strictObject({
  server: z.string().min(1).max(200),
  tool: z.string().min(1).max(200),
  resourceUri: z.string().min(1).max(2000).startsWith('ui://'),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  /** A digest of the MCP server's config (never its secrets): a grant cannot outlive a server whose name was re-pointed. Absent until the agent fills it. */
  serverDigest: z.string().min(8).max(128).optional(),
  bytes: z.number().int().min(0).max(MAX_APP_RESOURCE_BYTES),
  csp: z
    .strictObject({
      connectDomains: z.array(z.string().min(1).max(300)).max(64).optional(),
      resourceDomains: z.array(z.string().min(1).max(300)).max(64).optional(),
    })
    .optional(),
  prefersBorder: z.boolean().optional(),
});
export type AppRef = z.infer<typeof AppRefSchema>;
/** The most characters one record's words hold: a longer message is written as several records. */
export const MAX_RECORD_TEXT = 256 * 1024;
const Text = z.string().max(MAX_RECORD_TEXT);
/** Where a record is in the message it was cut from (a message over {@link MAX_RECORD_TEXT} is several records): its place and how many there are. */
const Piece = z.strictObject({
  index: z.number().int().min(0).max(MAX_COUNT),
  of: z.number().int().min(2).max(MAX_COUNT),
});
const Count = z.number().min(0).max(MAX_COUNT);

/**
 * One line of a ferret's `acp-v1` transcript, written by the runner from what it COMMITTED: the prompts it sent, the
 * agent's message and thought chunks merged per message, each tool's lifecycle, usage and how each turn ended. Never
 * written: the `session/new` parameters (MCP env), stderr, or any text of an error the agent sent.
 */
export const AcpRecordSchema = z.discriminatedUnion('kind', [
  z.strictObject({ v: z.literal(1), at: At, kind: z.literal('user'), text: Text, seq: Seq.optional() }),
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('assistant'),
    text: Text,
    seq: Seq.optional(),
    piece: Piece.optional(),
  }),
  /** Records the runner could not write: how many, and about how many bytes. Written once the file takes writes again, in the place they were missing. */
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('gap'),
    missing: Count,
    bytes: Count,
    reason: z.literal('tool-ids-reset').optional(),
    seq: Seq.optional(),
  }),
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('thought'),
    text: Text,
    seq: Seq.optional(),
    piece: Piece.optional(),
  }),
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('tool'),
    seq: Seq.optional(),
    id: z.string(),
    title: z.string().optional(),
    tool: z.string().optional(),
    status: z.string().optional(),
    input: z
      .string()
      .max(MAX_TOOL_PAYLOAD + 64)
      .optional(),
  }),
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('tool-update'),
    seq: Seq.optional(),
    id: z.string(),
    status: z.string().optional(),
    output: z
      .string()
      .max(MAX_TOOL_PAYLOAD + 64)
      .optional(),
  }),
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('usage'),
    seq: Seq.optional(),
    inputTokens: Count.optional(),
    outputTokens: Count.optional(),
    used: Count.optional(),
    size: Count.optional(),
  }),
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('turn'),
    seq: Seq.optional(),
    state: z.enum(['started', 'completed', 'aborted']),
    stopReason: z.string().optional(),
    cause: z.enum(['daemon-restart', 'agent-error', 'agent-exited']).optional(),
  }),
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('permission'),
    seq: Seq.optional(),
    tool: z.string(),
    asked: z.array(z.string()),
    chose: z.string().optional(),
    auto: z.literal(true).optional(),
  }),
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('error'),
    message: z.string().max(1000),
    seq: Seq.optional(),
  }),
  /** An MCP App a tool call produced (`_meta["ferretry.dev"].app` on its `tool_call_update`): `id` is the tool call's id. */
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('app'),
    id: z.string(),
    app: AppRefSchema,
    seq: Seq.optional(),
  }),
  /** The agent compacted its context (`_meta["ferretry.dev"].compaction`): why, and the context size either side when it knew. */
  z.strictObject({
    v: z.literal(1),
    at: At,
    kind: z.literal('compaction'),
    trigger: z.enum(['auto', 'manual', 'overflow']),
    tokensBefore: Count.optional(),
    tokensAfter: Count.optional(),
    seq: Seq.optional(),
  }),
]);
export type AcpRecord = z.infer<typeof AcpRecordSchema>;

/**
 * One transcript per ferret and ACP session, `<ferret>.<digest of the session id>`: the agent's own id never names a file. In a
 * folder of their own, which is all the Tail host may read of this plugin's state; it follows them (`outsideReader`): it only
 * reads, a record is appended whole and masked before it is written, and a line counts at its newline.
 */
export const ACP_TRANSCRIPTS = defineState({
  name: 'transcripts',
  path: 'transcripts/*.jsonl',
  store: 'jsonl',
  format: 1,
  schema: AcpRecordSchema,
  onDamaged: 'subsystem',
  outsideReader: 'tail',
});

/** The name of the record file's format to the Tail (`TailFile.format`): which `tail` half translates it. */
export const ACP_RECORDS = 'acp-v1';
/** The same records when Ferretry's own agent wrote them: a harness's code names this one, and its MCP Apps are then rows. */
export const FERRETRY_ACP_RECORDS = 'ferretry-acp-v1';

/**
 * `pending/<ferret>.json`: the one turn a ferret's agent is running, written before its prompt is sent and removed when the turn
 * ends. It is what proves a daemon restart cut a turn off, whatever the length of the transcript (which is bounded on read).
 */
export const ACP_PENDING = defineState({
  name: 'pending-turn',
  path: 'pending/*.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({ transcript: z.string().min(1).max(300), at: At }),
  onDamaged: { narrower: 'a damaged marker reads as no pending turn' },
});

/**
 * `highseq/<transcript>.json`: the highest `seq` ever committed to a transcript, kept beside it so a resume never depends on the
 * (bounded) tail of the transcript holding a numbered record: a tail made only of huge unnumbered records would read as 0 and the
 * agent's re-sends would land twice.
 */
export const ACP_HIGH_SEQ = defineState({
  name: 'high-seq',
  path: 'highseq/*.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({ seq: Seq }),
  onDamaged: { narrower: 'a damaged marker reads as no recorded seq; the transcript tail is read as well' },
});

/** The runner's per-ferret opaque tool-id salt, private JSON (0600), durable before any child can emit an id. */
export const ACP_TOOL_IDS = defineState({
  name: 'tool-ids',
  path: 'tool-ids/*.json',
  store: 'json',
  maxBytes: 1_024,
  format: 1,
  schema: z.strictObject({ salt: z.string().regex(/^[0-9a-f]{32}$/u) }),
  onDamaged: {
    narrower: 'a missing salt is replaced before startup; earlier tool pairing is explicitly marked as a gap',
  },
});

/**
 * `children/<ferret>.json`: the agent child a ferret's runner started, as its process id and the start time that process had
 * (the pair tells it from a later process that was given the same id). Written at spawn and removed when the child is reaped; a
 * daemon killed with no chance to stop its children leaves it, and the next daemon's boot reads it to end what is left.
 */
export const ACP_CHILDREN = defineState({
  name: 'child',
  path: 'children/*.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({ pid: z.number().int().positive(), start: z.string().min(1).max(100) }),
  onDamaged: { narrower: 'a damaged record reads as no child to end' },
});

/** What a ferret's journal and transcript say when the boot ended an agent the old daemon left running. */
export const RESTART_LEFTOVER = 'an agent the old daemon left running was stopped before this one started';

/** The sentence a turn cut off by a daemon restart is told in, in the ferret's journal and its transcript. */
export const RESTART_CUT_OFF = 'the daemon restarted while this turn was running; it was not finished';

// ─── what a harness plugin may ask of the runner (`uses: { acp: AcpPort }`) ───────────────────────────────────────

/** How a message is put to an ACP agent from outside the runner's own `deliver`: the seam `Harness.inject` is built on. */
export type AcpSendOutcome = 'handed' | 'unavailable' | 'uncertain';

/** Why an extension request got no answer: the agent's own JSON-RPC error, or the runner's (no live agent, a deadline, a closed child). */
export interface RpcFailure {
  readonly code: number;
  readonly message: string;
}

/** The extension methods a harness may call on its agent: `_ferretry/<name>`, the namespace the agent reserves for them. */
export type AcpExtensionMethod = `_ferretry/${string}`;

/** The most models, and the longest id or name, kept of what an agent says it can run: the agent is untrusted. */
export const MAX_AGENT_MODELS = 200;
export const MAX_AGENT_WORD = 200;

/** What an agent says about its models after `session/new` or `session/load`: the one it runs and the ones it lists. Bounded, words cleaned. */
export interface AcpModels {
  readonly current?: string;
  readonly available: readonly { readonly id: string; readonly name: string }[];
}

/**
 * What one live change of options came to. `set`: the agent took the call, and `confirmed` holds ONLY what the agent itself
 * returned as current afterwards (an option it did not report is absent, never filled in from the request). `refused`: the agent
 * answered an error or does not know the method. `busy`: a turn is running or a prompt is waiting; nothing was sent.
 * `unavailable`: no live agent for this ferret; nothing was sent.
 */
export type AcpSetOutcome =
  | { readonly kind: 'set'; readonly confirmed: AcpConfig }
  | { readonly kind: 'refused' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'unavailable' };

export interface AcpApi {
  /** Registry harnesses are resolved here; approval is re-read by every launch. */
  harnesses?(): AcpHarnessDirectory | undefined;
  /**
   * Puts `text` to the ferret's agent: a prompt now when none is running, else held in the ferret's own FIFO and sent when
   * the one running ends. `unavailable`: no live agent for this ferret (nothing sent); `uncertain`: it may have been sent.
   */
  send(ferret: string, text: string): Promise<AcpSendOutcome>;
  /**
   * A harness names the executables its agent runs as, each an exact absolute path it resolved (a runtime and its entry file, or a
   * CLI). The runner starts only a command whose every program path was named here: a path nobody registered is refused, whatever
   * the rest of the command looks like. A path that is relative, has a `.` or `..` part, a doubled or trailing `/`, or a NUL is not
   * taken, and `trust` says so by throwing. Repeating a path is harmless.
   */
  trust(executables: readonly string[]): void;
  /**
   * A harness names the variables its command may set with `NAME=value` after `env` (its agent's home, its telemetry switch). The
   * runner accepts an assignment only of a name registered here, and `trustEnvironment` refuses (by throwing) a name that changes
   * what a runtime loads or opens: `PATH`, `NODE_*` (`NODE_OPTIONS` opens a debugger port with no flag in the argv), `LD_*`,
   * `DYLD_*`, `BUN_*`, `NPM_*` and the like. Repeating a name is harmless.
   */
  trustEnvironment(names: readonly string[]): void;
  /**
   * A harness says how its ferrets' questions are met: `allow-once` takes the one-time allow, `ask` holds each for a person. A function,
   * read at each question of an agent that was joined again after a restart (its mode is never kept in the run file), so a setting
   * changed meanwhile counts. A harness that says nothing is asked. Repeating a harness replaces its function.
   *
   * With `auto` the function is read at EVERY question, of an agent this daemon launched too, and may answer `auto`: the harness then says for
   * the one call whether it goes, or the sentence that says why a person is asked, or the one the ferret is told no with at once. A failure of it asks. A question an MCP App's call
   * causes is never answered by it.
   */
  permissionsFor?(harness: string, resolve: (ferret: string) => AskMode, auto?: AutoLook): void;
  /** The ACP session id of the ferret's running agent: the `harnessConversation` a harness records after a start or resume. */
  session(ferret: string): Promise<string | undefined>;
  /**
   * The absolute path of the record file the Tail reads for this ferret: the session its agent has open now, else the newest
   * one it left; `undefined` for a ferret that never ran here. Only for a harness's `tailFile`: never shown, never logged.
   */
  recordFile(ferret: string): Promise<string | undefined>;
  /**
   * Resolves when nothing more will be written to `file` (a path `recordFile` named) for this ferret: the agent that had it open
   * has ended and every record it asked for is in the file. Immediately for a file no agent is writing. The caller bounds the wait.
   */
  written(ferret: string, file: string): Promise<void>;
  /** The ferret's transcript records, oldest first, newest `limit` of them: for a harness to build its `TranscriptReader` from. */
  records(ferret: string, limit: number): Promise<readonly AcpRecord[]>;
  /**
   * The assistant reply the ferret's agent is writing right now, not yet in its transcript (reply streaming,
   * `docs/reply-streaming.md`): `id` names the agent's life and the block, fixed while the block grows, new for the next one and never repeated
   * by a later life; `text` is the whole block so far, masked of what the runner handed the agent, minus a trailing run that may be the
   * start of such a value. `undefined` when no turn is running, the agent is writing a
   * thought or a tool call, or the ferret has no live agent. A pure read of memory: cheap.
   */
  draft(ferret: string): { readonly id: string; readonly text: string } | undefined;
  /**
   * One request to the ferret's live agent in an extension method (`_ferretry/…`), answered within `deadlineMs`. The method
   * namespace is closed: a standard ACP method is never sent through here. Optional until the runner implements it (an agent that
   * does not know the method answers `-32601`); a harness that needs it checks for the member.
   */
  request?(
    ferret: string,
    method: AcpExtensionMethod,
    params: unknown,
    deadlineMs: number,
  ): Promise<Result<unknown, RpcFailure>>;
  /**
   * Sets options on the ferret's LIVE session (`session/set_config_option`, one call per option, only the names of
   * {@link AcpConfigSchema}), between turns only. Optional: a runner without it reads as `unavailable`.
   */
  setOptions?(ferret: string, options: AcpConfig): Promise<AcpSetOutcome>;
  /** The models the ferret's agent listed when its session opened, or `undefined` when it listed none or there is no live agent. */
  agentModels?(ferret: string): AcpModels | undefined;
}
export const AcpPort = definePort<AcpApi>('acp');

/**
 * A harness's `tailFile` for a ferret on this runner. No runner on this daemon, or no file yet: no tail. It carries `settled`: the
 * Tail asks it when the ferret LEAVES this file, so the final reply still in the runner's write queue is in it before it is read.
 */
export async function acpTailFile(
  acp: AcpApi | undefined,
  ferret: string,
  format: string = ACP_RECORDS,
): Promise<{ readonly file: string; readonly format: string; readonly settled: () => Promise<void> } | undefined> {
  const file = await acp?.recordFile(ferret);
  return acp === undefined || file === undefined
    ? undefined
    : { file, format, settled: async () => await acp.written(ferret, file).catch(() => undefined) };
}
export * from './transcript-reader.ts';
export * from './harness-entry.ts';
export * from './harness-quirks.ts';
export * from './run.ts';
export * from './direct-switch.ts';
