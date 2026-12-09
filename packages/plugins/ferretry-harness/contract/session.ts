import type { AgentMode } from './ids.ts';
import type { CompactionMeta } from './meta.ts';
import type { ModelMessage, ModelRequest, ProviderError, StopReason, ToolChoice, Usage } from './provider.ts';
import type { ToolHost } from './tools.ts';

/** What the mode's system prompt is built from. Facts only; no credential, no endpoint. */
export interface SessionEnv {
  readonly sessionId: string;
  readonly mode: AgentMode;
  /** The work folder. */
  readonly cwd: string;
  /** `FY_AGENT_HOME`. */
  readonly home: string;
  readonly model: string;
  readonly effort?: string;
  readonly platform: string;
  /** The local date, ISO. */
  readonly date: string;
  /** Whether the work folder is a git work tree, and on which branch (absent when it is not a repository). */
  readonly git?: { readonly branch?: string; readonly root?: string };
  /** The context window in tokens, when the model's is known. */
  readonly windowTokens?: number;
  readonly skills: readonly { readonly name: string; readonly description: string; readonly path: string }[];
  /** One line saying which MCP servers are reachable, when any (free mode reaches them from bash). */
  readonly mcpNote?: string;
  readonly readableRoots: readonly string[];
}

/** What a model's limits are, in tokens, as the catalog knows them. */
export interface ModelLimits {
  readonly context: number;
  readonly input?: number;
  readonly output?: number;
}

/** One summarising model call (a compaction): the whole answer, not a stream. */
export interface SummaryResult {
  readonly text: string;
  readonly finish: StopReason;
  readonly usage: Usage;
}

/** One instruction file a mode folds into its prompt (`AGENTS.md`, `CLAUDE.md`), the path it came from and its text. */
export interface InstructionFile {
  readonly path: string;
  readonly scope: 'user' | 'project';
  readonly text: string;
}

export interface ModeDeps {
  readonly env: SessionEnv;
  readonly model: {
    /** The id the provider's API takes. */
    readonly apiId: string;
    /** The provider the login speaks (`anthropic`, `openai`, `deepseek`, …): a prompt family is chosen from it and the model id. */
    readonly providerId: string;
    readonly limit: ModelLimits;
  };
  /** One non-streaming model call for a summary, through the same adapter and the same retries as a turn. */
  summarize(request: ModelRequest, signal: AbortSignal): Promise<SummaryResult>;
  /** `LaunchSpec.compactAt`: overrides the compaction ceiling, in tokens. */
  readonly compactAt?: number;
  /** Reads the user's and the project's instruction files (bounded, 40 000 characters each). */
  readInstructions(): Promise<readonly InstructionFile[]>;
  readonly now: () => number;
  /**
   * What a tool's shell may see: the launch's environment WITHOUT the provider's key and the owner's credential (one function, `shellEnvOf`,
   * builds it for both modes). Free mode's one bash tool runs with it; strict mode's tools are given the same by the composition.
   */
  readonly shellEnv: Readonly<Record<string, string>>;
  /**
   * A live record (read on every use) of the values to mask: the launch's whole environment and any key a renewal brought later. Read by the
   * masker only, never handed to a shell. Absent, `shellEnv` and the process environment are masked.
   */
  readonly maskEnv?: Readonly<Record<string, string>>;
  /** NAMES (never values) of the variables whose values are masked wherever they would reach the chat: the provider key and the credentials. */
  readonly secretVars: readonly string[];
}

/** Why a compaction happened and how big the context was either side (the loop turns this into the `_meta.compaction` update). */
export interface CompactionNote {
  readonly trigger: CompactionMeta['trigger'];
  readonly tokensBefore: number;
  readonly tokensAfter: number;
}

/**
 * One model call, prepared. **`messages` REPLACES the loop's whole in-memory history, every call**: whatever a mode adopted (free
 * mode's edited `transcript.json`), pruned, reminded or compacted is what the loop keeps and sends, and the next call's input
 * starts from it. The loop never merges its own copy back in.
 */
export interface PreparedCall {
  readonly messages: readonly ModelMessage[];
  /** A system prompt that differs from `ModeDriver.system` for this call (per-call reminders live in the messages, not here). */
  readonly system?: string;
  /** Present when this preparation compacted the context. */
  readonly compaction?: CompactionNote;
  /** `none` on the last allowed step: the model may not call a tool, only answer (strict mode's MAX_STEPS reminder). Absent = the provider's default. */
  readonly toolChoice?: ToolChoice;
}

/**
 * Running totals of what the provider reported for this session. Counts come ONLY from provider usage, never estimated: a
 * provider that reports none leaves the numbers at what was last reported (zero before the first call). The loop (A) fills them.
 */
export interface SessionTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly costUsd?: number;
}

export interface PrepareCallInput {
  readonly messages: readonly ModelMessage[];
  readonly step: number;
  /** The most model calls this turn may make: the loop's own limit, so a mode can tell the last step. */
  readonly maxSteps: number;
  /** 1-based count of the person's prompts so far. */
  readonly turn: number;
  /** The provider-reported size of the last request's context; absent before the first call or when the provider reports none. Never estimated. */
  readonly contextTokens?: number;
  /** The provider's usage for the last call, as reported. Absent before the first call. */
  readonly lastUsage?: Usage;
  /** Session totals from provider usage only; A fills them. */
  readonly totals: SessionTotals;
  readonly signal: AbortSignal;
}

/** What the loop tells a mode when a turn ends. Counts are provider-reported only, never estimated; A fills them. */
export interface AfterTurnInput {
  readonly turn: number;
  readonly contextTokens?: number;
  readonly lastUsage?: Usage;
  readonly totals: SessionTotals;
  /** Wall-clock time the turn took. */
  readonly elapsedMs: number;
}

/** The result of an emergency compaction. Like {@link PreparedCall}, `messages` replaces the loop's history. */
export interface CompactedHistory {
  readonly messages: readonly ModelMessage[];
  readonly compaction: CompactionNote;
}

/**
 * One loop, one provider interface: a mode is the loop's collaborator, never a second loop. It reads everything it needs from the
 * `messages` it is given; there are no per-event hooks.
 */
export interface ModeDriver {
  /** The system prompt for this session. */
  system(env: SessionEnv): Promise<string>;
  /** The tools the model sees: free offers ONE bash tool and ignores the rest, strict offers the host's set. */
  tools(host: ToolHost): ToolHost;
  /** Runs before every model call: adopts edits, reminders, prune, compaction (a compaction makes its own call through `deps.summarize`). */
  prepareCall(input: PrepareCallInput): Promise<PreparedCall>;
  /** Runs after a turn ends (free: appends the status line; strict: nothing it must wait for). */
  afterTurn?(input: AfterTurnInput): Promise<void>;
  /** The emergency compaction, called on a `ProviderError` of kind `context-length`; `undefined` when nothing can shrink. */
  compactNow(signal: AbortSignal): Promise<CompactedHistory | undefined>;
  /**
   * Called ONCE per call on a `ProviderError` of kind `bad-request` (free mode restores its last accepted transcript and answers
   * `retry`). Absent: the loop fails the turn with the error's sentence.
   */
  onProviderError?(error: ProviderError): Promise<'retry' | 'fail'>;
}
