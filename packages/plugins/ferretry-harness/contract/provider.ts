// The model-call shapes: adopted from the providers builder's seam file (PR B), minus its error event: a provider retries inside
// itself and THROWS a `ProviderError` when it gives up (see below).
import { z } from 'zod';
import type { ToolSpec } from './tools.ts';

// ─── what a login hands the agent: NAMES of variables, never a value ──────────────────────────────────────────────

/** The three wire protocols the agent speaks: no SDK, three thin adapters. */
export const WIRES = ['anthropic-messages', 'openai-chat', 'openai-responses'] as const;
export const WireSchema = z.enum(WIRES);
export type Wire = z.infer<typeof WireSchema>;

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;

/**
 * How a login's provider is reached. The variable names say where the Vault put the key and the address in the child's
 * environment; their VALUES never appear in a plan, a journal, a transcript or an error. The daemon writes it to
 * `PROVIDER_PLAN_FILE` in the agent's home at every launch.
 */
export const ProviderPlanSchema = z.strictObject({
  wire: WireSchema,
  /** The variable that holds the key (or bearer token). */
  keyVar: z.string().regex(VARIABLE_NAME),
  /** The variable that holds the base URL, when the login carries one. */
  baseUrlVar: z.string().regex(VARIABLE_NAME).optional(),
  /** A base URL the preset itself fixes (a public address, never a user's), when there is no variable. */
  baseUrl: z.url().optional(),
  defaultModel: z.string().min(1).max(200).optional(),
  /**
   * Set by the daemon only when the launch bound the key variable to a Sign-in-with-ChatGPT login (an access token that lives an hour):
   * the agent may ask for a renewed key once after a 401. The route decides again on its own (harness, login kind, binding), so a
   * plan file edited to say this gains nothing.
   */
  renew: z.literal('chatgpt').optional(),
});
export type ProviderPlan = z.infer<typeof ProviderPlanSchema>;

/** What the host-side login may give the agent beyond variables: a way to renew a key that expires (the ChatGPT sign-in's access token). */
export interface ProviderHooks {
  /** Asks the host for a renewed key after the provider answered 401; `undefined` when it cannot. The value is used, never logged. */
  readonly renewKey?: () => Promise<string | undefined>;
}

// ─── what a mode sends a model, and what comes back ───────────────────────────────────────────────────────────────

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

/** `auto` lets the model decide; `none` forbids a tool call on this request (the last allowed step). */
export type ToolChoice = 'auto' | 'none';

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
  /** Absent = `auto`. `none` is sent only on the loop's last step (the wires spell it their own way; tools stay declared so a cached prefix is unchanged). */
  readonly toolChoice?: ToolChoice;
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

export interface ProviderAdapter {
  /**
   * One model call, as events, ending after `stop`. A provider retries inside itself (backoff, 429, 5xx, a dropped stream) and,
   * when it gives up, THROWS a {@link ProviderError} from the iteration; an aborted `signal` throws one of kind `cancelled`.
   */
  stream(req: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}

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

/**
 * What a provider throws when it gives up: ONE plain `sentence` (never the provider's body, never a credential) and a `kind` a
 * mode can act on (`context-length` is answered by compacting). `retryable` says whether the same request may succeed later.
 */
export class ProviderError extends Error {
  override readonly name = 'ProviderError';
  constructor(
    readonly sentence: string,
    readonly kind: ErrorKind,
    readonly options: { readonly status?: number; readonly retryable?: boolean } = {},
  ) {
    super(sentence);
  }
}
