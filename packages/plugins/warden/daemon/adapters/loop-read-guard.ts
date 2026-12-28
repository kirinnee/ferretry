import type { LoopNote } from '../../contract/loop-state.ts';
import type { LoopReading } from '../lib/loop-detector.ts';
import { readToolLoop } from './loop-transcript.ts';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';

/** What the guard reads of the world. */
export interface LoopReadGuardPorts {
  readonly conversation: Pick<ConversationApi, 'transcriptEvents'>;
  /** The Warden's own look at a ferret: when its transcript last grew (`lastTranscriptAt`). */
  readonly liveness: { ledger(sessionId: string): { readonly lastTranscriptAt?: string } | undefined };
  nowMs(): number;
}

interface Looked {
  /** When this process first looked at the ferret: no circle drawn BEFORE it is news (nobody is told about old circles after an update). */
  readonly firstAt: number;
  /** The transcript instant of the last read. */
  readonly mark: string | undefined;
}

/**
 * The loop detector's read of one ferret, with two guards a 200-event read every 30 seconds for EVERY Claude ferret needs:
 *
 * - **Only when the conversation moved.** The Warden already knows when a ferret's transcript last grew
 *   (`lastTranscriptAt`); while that instant is the one of the last read there is nothing new to read, and the answer is
 *   "no opinion" (the detector leaves its note as it is). A ferret with no such instant is read every time.
 * - **Nothing older than the first look counts.** The first time this process looks at a ferret, the circles already in its
 *   window are history: only events after that first look (or after its turn began, whichever is later) can make one.
 *
 * Both live in memory only: a restart reads each ferret once more and counts from then.
 */
export class LoopReadGuard {
  readonly #looked = new Map<string, Looked>();

  constructor(private readonly ports: LoopReadGuardPorts) {}

  readonly read = async (
    target: { readonly id: string; readonly turnStartedAt?: string },
    previous?: LoopNote,
  ): Promise<LoopReading> => {
    const mark = this.ports.liveness.ledger(target.id)?.lastTranscriptAt;
    const seen = this.#looked.get(target.id);
    if (seen !== undefined && mark !== undefined && seen.mark === mark) return { kind: 'unknown' };
    const firstAt = seen?.firstAt ?? this.ports.nowMs();
    this.#looked.set(target.id, { firstAt, mark });
    return await readToolLoop(
      this.ports.conversation,
      target.id,
      Math.max(Date.parse(target.turnStartedAt ?? ''), firstAt),
      this.ports.nowMs(),
      previous,
    );
  };
}
