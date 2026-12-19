// Ported from anomalyco/opencode@36ba068fa066832bbbd360480558bbfedcbaf25f:packages/core/src/session/compaction.ts:1190-1223,1268-1285 (`estimatePrompt`, `hasMeasuredPrompt`, `promptTokens`) — MIT, Copyright (c) 2025 opencode. Changes: over the strict mode's message model; the model/variant/agent match checks are dropped (one session, one model).
import { estimateTokens, type Message, type Tokens } from '../model.ts';
import { CLEARED_OUTPUT } from '../prune.ts';

/** The prompt size: what the provider last counted, plus an estimate of what came after. */
export interface Estimate {
  readonly measured: number;
  readonly estimated: number;
}

/** What every request carries besides the messages, in estimated tokens. */
export interface RequestOverhead {
  readonly system: number;
  readonly tools: number;
}

export const total = (estimate: Estimate): number => estimate.measured + estimate.estimated;

const promptTokens = (tokens: Pick<Tokens, 'input' | 'cache'>): number =>
  tokens.input + tokens.cache.read + tokens.cache.write;

/** A provider's own count is trusted only on a successful assistant message that actually counted a prompt. */
const hasMeasuredPrompt = (message: Message): boolean =>
  message.role === 'assistant' &&
  message.error !== true &&
  message.tokens !== undefined &&
  promptTokens(message.tokens) > 0;

const toolResultTokens = (message: Message): number =>
  message.parts.reduce((sum, part) => {
    if (part.type !== 'tool') return sum;
    if (part.state.status === 'completed')
      return sum + estimateTokens(part.state.compactedAt === undefined ? part.state.output : CLEARED_OUTPUT);
    if (part.state.status === 'error') return sum + estimateTokens(part.state.error);
    return sum;
  }, 0);

/** One message as the provider would count it: text, reasoning, tool calls and tool results. */
const estimateMessage = (message: Message): number =>
  message.parts.reduce((sum, part) => {
    if (part.type === 'text' || part.type === 'reasoning') return sum + estimateTokens(part.text);
    return sum + estimateTokens(part.tool + (JSON.stringify(part.input) ?? ''));
  }, toolResultTokens(message));

/**
 * The size of the prompt `messages` send. With a measured assistant message, its provider count covers everything up
 * to and including its own output; what follows, and its own local tool results (which the provider never saw), are
 * estimated. With none, the whole request is estimated.
 */
export const estimatePrompt = (messages: readonly Message[], overhead: RequestOverhead): Estimate => {
  const anchorIndex = messages.findLastIndex(hasMeasuredPrompt);
  const anchor = messages[anchorIndex];
  if (anchor === undefined || anchor.tokens === undefined) {
    return {
      measured: 0,
      estimated: overhead.system + overhead.tools + messages.reduce((sum, m) => sum + estimateMessage(m), 0),
    };
  }
  const tokens = anchor.tokens;
  return {
    measured: tokens.input + tokens.cache.read + tokens.cache.write + tokens.output + tokens.reasoning,
    estimated:
      toolResultTokens(anchor) + messages.slice(anchorIndex + 1).reduce((sum, m) => sum + estimateMessage(m), 0),
  };
};

/**
 * Whether automatic compaction is due: the prompt has reached the ceiling. Never right after a compaction (the
 * request is rebuilt from the checkpoint first).
 */
export const isDue = (messages: readonly Message[], ceiling: number, estimate: Estimate): boolean => {
  if (messages.at(-1)?.checkpoint !== undefined) return false;
  return total(estimate) >= ceiling;
};
