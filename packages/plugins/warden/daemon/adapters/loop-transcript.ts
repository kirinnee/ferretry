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

/** A transport receipt alone is insufficient: Mailbox must name its exact transcript evidence. */
export async function provenLoopNoteAt(
  conversation: Pick<ConversationApi, 'sendRecord'>,
  ferret: string,
  sendId: string,
  nowMs: number,
): Promise<string | undefined> {
  try {
    const send = await conversation.sendRecord(ferret as FerretId, sendId);
    if (send?.fate !== 'delivered' || send.evidence === undefined) return undefined;
    const observed = Date.parse(send.evidence.observedAt),
      accepted = Date.parse(send.acceptedAt);
    return Number.isFinite(observed) && Number.isFinite(accepted) && observed >= accepted && observed <= nowMs
      ? send.evidence.observedAt
      : undefined;
  } catch {
    return undefined;
  }
}
