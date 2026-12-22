import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { LoopNote } from '../../contract/loop-state.ts';
import { inspectToolLoop, type LoopStyle, type LoopReading } from '../lib/loop-detector.ts';

/** Conversation owns masking and integrity. A gap, pending bytes or damaged window gives no opinion. */
export async function readToolLoop(
  conversation: Pick<ConversationApi, 'transcriptEvents'>,
  ferret: string,
  sinceMs: number,
  nowMs: number,
  previous?: LoopNote,
  style: LoopStyle = 'flagged',
): Promise<LoopReading> {
  try {
    const tail = await conversation.transcriptEvents(ferret as FerretId, { limit: 200, strict: true });
    return tail.ok ? inspectToolLoop(tail.value.events, sinceMs, nowMs, previous, style) : { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}
