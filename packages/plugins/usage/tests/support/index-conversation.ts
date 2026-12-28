import type { ContextEvent, ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { ok } from '@ferretry/std';
import { usage } from './context-fixtures.ts';

/**
 * A Conversation whose transcript for each named ferret is the requests a test hands over, as ONE page of context events, which
 * is what the Insights index reads a finished ferret from (Context's fold). A ferret that is not named has no per-turn read:
 * the index then says "unknown", never zero.
 */
export function conversationWithRequests(requests: ReadonlyMap<string, readonly ContextEvent[]>) {
  return {
    ...fakeConversation(),
    events: async (ferret: string, options?: { readonly from?: number }) => {
      const events = requests.get(ferret);
      if (events === undefined) return { ok: false as const, error: { code: 'unreadable', message: 'no transcript' } };
      const from = options?.from ?? 0;
      const page: ContextEventPage = {
        v: 1,
        spendFromOffset: 0,
        file: `transcript-${ferret}`,
        checkpoint: 'c',
        from,
        end: 4_000,
        size: 4_000,
        events: from === 0 ? [...events] : [],
      };
      return ok(page);
    },
  };
}

/** One model request of a ferret: `input` uncached tokens and `output` tokens on `model`, with nothing cached. */
export const requestOf = (seconds: number, id: string, input: number, output: number, model = 'claude-sonnet-4-5') =>
  usage(seconds, {
    messageId: id,
    model,
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    contextTokens: input,
  });
