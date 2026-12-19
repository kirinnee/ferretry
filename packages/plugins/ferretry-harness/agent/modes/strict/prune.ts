// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/session/compaction.ts:28-33,262-315 (prune) and message-v2.ts:309 (the cleared-output text) — MIT, Copyright (c) 2025 opencode. Changes: switched ON (upstream gates it behind `compaction.prune`); pure, returns new messages with `compactedAt` set instead of updating stored parts.
import { estimateTokens, type Message } from './model.ts';

/** Pruning starts only when more than this many tokens of old tool output can be freed. */
export const PRUNE_MINIMUM = 20_000;
/** The newest tool output kept whole, in estimated tokens. */
export const PRUNE_PROTECT = 40_000;
/** Tools whose output is never pruned. */
export const PRUNE_PROTECTED_TOOLS: readonly string[] = ['skill'];

/** What a pruned tool result reads as when the conversation is next sent. */
export const CLEARED_OUTPUT = '[Old tool result content cleared]';

export interface PruneResult {
  readonly messages: readonly Message[];
  /** Estimated tokens freed; 0 when nothing was pruned. */
  readonly freed: number;
  /** How many tool results were cleared. */
  readonly count: number;
}

/**
 * Walks the conversation from the newest part backwards, keeping the newest `PRUNE_PROTECT` tokens of completed tool
 * output and marking every older one for clearing, but only when that frees more than `PRUNE_MINIMUM`. The walk skips
 * the latest user turn entirely, stops at a summary message, and stops at the first output already cleared.
 */
export const prune = (messages: readonly Message[], now: number): PruneResult => {
  let total = 0;
  let pruned = 0;
  let turns = 0;
  const marked = new Set<string>();

  walk: for (let m = messages.length - 1; m >= 0; m--) {
    const message = messages[m];
    if (message === undefined) continue;
    if (message.role === 'user') turns++;
    if (turns < 2) continue;
    if (message.role === 'assistant' && message.summary === true) break walk;
    for (let p = message.parts.length - 1; p >= 0; p--) {
      const part = message.parts[p];
      if (part === undefined || part.type !== 'tool') continue;
      if (part.state.status !== 'completed') continue;
      if (PRUNE_PROTECTED_TOOLS.includes(part.tool)) continue;
      if (part.state.compactedAt !== undefined) break walk;
      const estimate = estimateTokens(part.state.output);
      total += estimate;
      if (total <= PRUNE_PROTECT) continue;
      pruned += estimate;
      marked.add(`${message.id}\u0000${part.callId}`);
    }
  }

  if (pruned <= PRUNE_MINIMUM) return { messages, freed: 0, count: 0 };
  return {
    freed: pruned,
    count: marked.size,
    messages: messages.map(message => ({
      ...message,
      parts: message.parts.map(part =>
        part.type === 'tool' && part.state.status === 'completed' && marked.has(`${message.id}\u0000${part.callId}`)
          ? { ...part, state: { ...part.state, compactedAt: now } }
          : part,
      ),
    })),
  };
};
