import type { ApplyingAnswer, AskSourceV2 } from '@ferretry/core-asks/contract/v2';
import type { HarnessGate } from '@ferretry/core-mailbox/contract';
import type { ConversationApi } from '../../contract/index.ts';
import channel from '../../daemon/features/channel.feature.ts';
import { composeConversation } from '../../daemon/features/compose.ts';
import drafts from '../../daemon/features/drafts.feature.ts';
import hypermedia from '../../daemon/features/hypermedia.feature.ts';
import prompts from '../../daemon/features/prompts.feature.ts';
import questions from '../../daemon/features/questions.feature.ts';
import queue from '../../daemon/features/queue.feature.ts';
import turns from '../../daemon/features/turns.feature.ts';
import type { ConversationContext } from '../../daemon/features/types.ts';
import type { ReadingHalf } from '../../daemon/reading.ts';
import type { TranscriptEvent } from '../../daemon/seams/transcript-types.ts';

/**
 * Conversation's part a on its own: every feature except `reading` and `ferret-changes`, composed over the ports a test
 * hands it, the way `daemon/index.ts` composes them in production. Part b is a stand-in that holds only what part a
 * reads of it (the stored originals and a Codex transcript's tail).
 */
export function buildConversationA(deps: {
  readonly kernel: ConversationContext['kernel'];
  readonly ferrets: ConversationContext['ferrets'];
  readonly asks: ConversationContext['asks'];
  readonly hooks: ConversationContext['hooks'];
  readonly gate: HarnessGate;
  readonly mailbox: ConversationContext['mailbox'];
  readonly attachments?: { readonly download: ReadingHalf['download'] };
  readonly questionEvents?: (
    ferret: string,
    limit?: number,
  ) => Promise<readonly TranscriptEvent[] | 'unreadable' | undefined>;
  readonly questionConversation?: (ferret: string) => Promise<string | undefined>;
}) {
  // The `apply` hook Conversation registers with Asks at build, kept so a test can run it the way the store would.
  let registered: AskSourceV2 | undefined;
  const context: ConversationContext = {
    daemon: undefined as never,
    kernel: deps.kernel,
    ferrets: deps.ferrets,
    // A view over the test's port (not a copy), so a test that replaces one of its methods later is heard.
    asks: new Proxy(deps.asks, {
      get: (target, property, receiver) =>
        property === 'registerSource'
          ? (source: AskSourceV2) => {
              registered = source;
              target.registerSource(source);
            }
          : Reflect.get(target, property, receiver),
    }),
    hooks: deps.hooks,
    mailbox: deps.mailbox,
    gate: deps.gate,
    clock: { now: () => deps.kernel.clock.now() },
    late: {
      reading: {
        questionEvents: deps.questionEvents ?? (async () => undefined),
        questionConversation: deps.questionConversation ?? (async () => undefined),
        download: deps.attachments?.download ?? (async () => undefined),
      } as unknown as ReadingHalf,
    },
  };
  const served = composeConversation([channel, drafts, hypermedia, prompts, questions, queue, turns], context);
  const taken = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new Error(`part a serves no ${what}`);
    return value;
  };
  return {
    api: served.port as ConversationApi,
    routes: served.routes,
    sockets: served.sockets,
    /** An answer landed (`asks.v2.answered`): the wake-up Asks publishes. */
    onAnswered: async (answered: { readonly ask: string; readonly answerId?: string; readonly raiser?: string }) =>
      await taken(
        served.subscribers['asks.v2.answered'],
        'asks.v2.answered',
      )({
        answerId: 'an_000000000000000000000000',
        raiser: 'conversation',
        ...answered,
      } as never),
    withdrawQuestion: async (ferret: string) => await context.late.questions?.withdraw(ferret),
    /** The owner's answer as the store hands it to `apply`, before the ask is marked answered. */
    applyQuestionAnswer: async (answer: ApplyingAnswer) => await taken(registered?.apply, 'registered apply')(answer),
    stop: served.stop,
  };
}
