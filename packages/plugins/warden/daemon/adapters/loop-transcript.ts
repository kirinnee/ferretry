import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { inspectToolLoop, type LoopReading, type LoopExpectation } from '../lib/loop-detector.ts';

/** Conversation owns the transcript and its read-scoped mask. An unreadable tail gives no opinion. */
export async function readToolLoop(
  conversation: Pick<ConversationApi, 'transcriptEvents'>,
  ferret: string,
  sinceMs: number,
  nowMs: number,
  afterMs?: number,
  expected?: LoopExpectation,
): Promise<LoopReading> {
  try {
    const tail = await conversation.transcriptEvents(ferret as FerretId, { limit: 200 });
    return tail.ok ? inspectToolLoop(tail.value.events, sinceMs, nowMs, afterMs, expected) : { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}
