import type { AgentMode } from './ids.ts';
import type { CompactionMeta } from './meta.ts';
import type { ModelMessage, ModelRequest, ProviderError, StopReason, Usage } from './provider.ts';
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

/** The conversation as a mode sees it before each model call. Immutable: a mode returns a new one. */
export interface SessionState {
  readonly messages: readonly ModelMessage[];
  /** 1-based count of the person's prompts so far. */
  readonly turn: number;
  /** 1-based model call within the turn. */
  readonly step: number;
  /** The provider-reported size of the last request's context, once there has been one. */
  readonly contextTokens?: number;
  readonly totals: Usage;
  /** Set by a mode that wants the loop to stop calling the model this turn (strict's last step). */
  readonly final?: boolean;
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
}

export interface PrepareCallInput {
  readonly messages: readonly ModelMessage[];
  readonly step: number;
  readonly signal: AbortSignal;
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
  afterTurn(): Promise<void>;
  /** The emergency compaction, called on a `ProviderError` of kind `context-length`; `undefined` when nothing can shrink. */
  compactNow(signal: AbortSignal): Promise<CompactedHistory | undefined>;
  /**
   * Called ONCE per call on a `ProviderError` of kind `bad-request` (free mode restores its last accepted transcript and answers
   * `retry`). Absent: the loop fails the turn with the error's sentence.
   */
  onProviderError?(error: ProviderError): Promise<'retry' | 'fail'>;
}
