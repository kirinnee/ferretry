/**
 * The strict session's own conversation model: the minimum a prune, a reminder and a compaction need to read.
 *
 * It is deliberately NOT the harness contract's `SessionState`: this folder's logic is pure over this shape, and
 * `index.ts` is the one place that converts between the two. All values are immutable; every function returns a new
 * array rather than editing the one it was given (upstream mutates; this port does not).
 */

/** Token counts a provider reported for one assistant message. Never estimated. */
export interface Tokens {
  readonly input: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cache: { readonly read: number; readonly write: number };
  /** Some providers report a total; when present and non-zero it wins (upstream `overflow.ts`). */
  readonly total?: number;
}

type ToolState =
  | {
      readonly status: 'completed';
      readonly output: string;
      /** Epoch ms the output was pruned; the output is then shown as `[Old tool result content cleared]`. */
      readonly compactedAt?: number;
    }
  | { readonly status: 'error'; readonly error: string }
  | { readonly status: 'pending' | 'running' };

export type Part =
  | { readonly type: 'text'; readonly text: string; readonly synthetic?: boolean; readonly ignored?: boolean }
  | { readonly type: 'reasoning'; readonly text: string }
  | {
      readonly type: 'tool';
      readonly tool: string;
      readonly callId: string;
      readonly input: unknown;
      readonly state: ToolState;
    };

export interface Message {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  /** The agent that produced or was asked for the turn: `build` (default) or `plan`. */
  readonly agent: string;
  /** True on the assistant message that holds a compaction summary (upstream `info.summary`). */
  readonly summary?: boolean;
  readonly parts: readonly Part[];
  readonly tokens?: Tokens;
  /**
   * On the user message a compaction left behind: the summary and the recent text kept beside it, and the user's
   * latest request (clipped once, to a budget, and carried unchanged by later checkpoints) — shown to the model
   * OUTSIDE the historical frame, as the work still in progress.
   */
  readonly checkpoint?: { readonly summary: string; readonly recent: string; readonly pinned?: string };
  /** Set when the provider failed or the turn was aborted; such a message is never trusted as a measurement. */
  readonly error?: boolean;
}

/** What the model in use is, as far as the strict mode needs: id substring routing and the window. */
export interface ModelInfo {
  /** The provider's own model id (upstream `model.api.id`), e.g. `claude-opus-5-5`. */
  readonly apiId: string;
  /** The login/provider label (upstream `model.providerID`); only Kimi routing reads it. */
  readonly providerId: string;
  readonly limit: { readonly context: number; readonly input?: number; readonly output?: number };
}

const CHARS_PER_TOKEN = 4;

/** `Token.estimate` of upstream `packages/core/src/util/token.ts`: characters / 4, rounded. */
export const estimateTokens = (input: string): number => Math.max(0, Math.round(input.length / CHARS_PER_TOKEN));
