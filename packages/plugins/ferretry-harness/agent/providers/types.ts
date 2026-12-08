// The shapes this folder speaks. ONE seam file: FH-0 owns the contract (`contract/`), and until it is on origin these are the
// stubs spelled in PLAN §3 plus the proposal for `ModelRequest` / `ModelEvent` that §3 leaves to FH-0. When FH-0 lands, the
// declarations that exist there are replaced by `export type { … } from '../../contract/index.ts'` in THIS file only, so no
// other file in the folder changes.

export type Wire = 'anthropic-messages' | 'openai-chat' | 'openai-responses';

/** Names only: the values reach this process through its environment (the Vault's child environment). */
export interface ProviderPlan {
  readonly wire: Wire;
  readonly keyVar: string;
  readonly baseUrlVar?: string;
  readonly baseUrl?: string;
  readonly defaultModel?: string;
}

export type JsonSchema = Readonly<Record<string, unknown>>;

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly input: JsonSchema;
  readonly kind: 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'fetch' | 'other';
}

/** How hard the model should think. `none` turns thinking off where the provider allows it. */
export type Effort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type UserPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mediaType: string; readonly data: string /* base64, no prefix */ };

/**
 * A piece of an assistant message. `native` is a piece the provider must get back VERBATIM on a later call (an Anthropic
 * thinking block with its signature, an OpenAI encrypted reasoning item, a chat `reasoning_content` field): the journal
 * keeps it as it came, and another wire drops the pieces that are not its own.
 */
export type AssistantPart =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'tool-call';
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
      /** Vendor fields that belong to the call and go back with it (e.g. Gemini `extra_content.google.thought_signature`). */
      readonly native?: Readonly<Record<string, unknown>>;
    }
  | { readonly type: 'native'; readonly wire: Wire; readonly value: unknown };

export type ModelMessage =
  | { readonly role: 'user'; readonly content: string | readonly UserPart[] }
  | { readonly role: 'assistant'; readonly parts: readonly AssistantPart[] }
  | { readonly role: 'tool'; readonly callId: string; readonly text: string; readonly isError?: boolean };

export interface ModelRequest {
  /** The model name the provider knows. Empty means the plan's `defaultModel`. */
  readonly model: string;
  readonly system: string;
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly ToolSpec[];
  readonly effort?: Effort;
  readonly maxOutputTokens?: number;
  /** Stable per session: the cache-affinity key (`prompt_cache_key`, `session_id`, `x-session-id`). */
  readonly sessionId?: string;
  /** Ask for reasoning summaries where the wire has them (OpenAI Responses). */
  readonly reasoningSummary?: 'auto' | 'concise' | 'detailed';
  readonly parallelToolCalls?: boolean;
  /** Fields merged into the request body last; they always win (Freehand `request_extra`). */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** Tokens, normalised across wires. `input` is the WHOLE prompt (cached and cache-written tokens included). */
export interface Usage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly reasoning?: number;
  readonly costUsd?: number;
}

export type StopReason = 'end' | 'tool-use' | 'length' | 'refusal' | 'context-full';

export type ErrorKind =
  | 'auth'
  | 'not-found'
  | 'bad-request'
  | 'context-length'
  | 'rate-limit'
  | 'overloaded'
  | 'server'
  | 'network'
  | 'timeout'
  | 'stream'
  | 'config'
  | 'cancelled';

/** What a stream yields. A call that fails does NOT yield: `stream()` throws a {@link ProviderError} (after the retries B owns). */
export type ModelEvent =
  | { readonly type: 'text'; readonly delta: string }
  | { readonly type: 'thought'; readonly delta: string }
  /** A COMPLETE call (its arguments finished streaming). `invalid` says why it must not run. */
  | {
      readonly type: 'tool-call';
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
      readonly invalid?: string;
    }
  | { readonly type: 'usage'; readonly usage: Usage }
  /** The end of a good reply. `message` is the whole assistant message, ready to be journalled and sent back. */
  | {
      readonly type: 'stop';
      readonly reason: StopReason;
      readonly message: readonly AssistantPart[];
      readonly model?: string;
    };

/**
 * A model call that could not finish. `sentence` is ONE plain sentence for the person — never the provider's body, a header,
 * a URL or a credential. Thrown out of `stream()` after B has retried what it may (429, 5xx and network failures before any
 * delta was yielded); one thrown after output reached the caller is `retryable` and the turn loop decides. A cancel by the
 * AbortSignal is a ProviderError of kind `cancelled`.
 */
export class ProviderError extends Error {
  readonly kind: ErrorKind;
  readonly sentence: string;
  readonly status: number | undefined;
  /** True when the same request may succeed if sent again (after what the retries here already tried). */
  readonly retryable: boolean;
  constructor(init: {
    readonly kind: ErrorKind;
    readonly sentence: string;
    readonly status?: number;
    readonly retryable: boolean;
  }) {
    super(init.sentence);
    this.name = 'ProviderError';
    this.kind = init.kind;
    this.sentence = init.sentence;
    this.status = init.status;
    this.retryable = init.retryable;
  }
}

export interface ProviderAdapter {
  /** Streams one reply. Throws {@link ProviderError} when the call fails. */
  stream(req: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}
