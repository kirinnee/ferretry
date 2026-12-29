import type { FerretId } from '../../../contract/ids.ts';
import { type Runner, runnerDeliveryFailure, type RunnerHandle } from '../../../contract/kinds/runner.ts';
import type { SessionEffectAdmission, SessionEffectStanding } from '../session/effects/index.ts';
import { typePointer } from './pointer-retry.ts';
import type { StopFirst } from './stop-first.ts';

/** A ferret's first message, and where its one typing stands in the effect ledger. */
export interface FirstMessage {
  readonly prompt: string;
  readonly instruction: string;
  readonly standing: SessionEffectStanding;
}

/**
 * What became of a first message handed to a ferret that runs: `sent`; `not-sent`, nothing was typed and it may be sent again; `unsure`,
 * its typing began and nothing proved that it arrived, so it is never typed again; `gone`, somebody else sent it or threw it away first.
 */
export type FirstMessageFate = 'sent' | 'not-sent' | 'unsure' | 'gone';

export interface FirstMessageHand {
  readonly runner: Runner;
  readonly handle: RunnerHandle;
  readonly ferret: FerretId;
  readonly text: string;
  /** It is in a turn, so the message goes into its own queue; else to its prompt. */
  readonly busy: boolean;
  readonly stopFirst: Pick<StopFirst, 'over'>;
  readonly stands: () => boolean;
  readonly pause: (ms: number) => Promise<void>;
  /** The ledger's admission, asked right before the first key: only `perform` types. */
  readonly admit: () => Promise<SessionEffectAdmission>;
  readonly settle: () => Promise<void>;
}

/** Hands a first message that was left unsent to its RUNNING ferret, once: two presses, two devices or a restart between them type it once. */
export async function handFirstMessage(hand: FirstMessageHand): Promise<FirstMessageFate> {
  const { runner, handle, ferret, text } = hand;
  let admission: SessionEffectAdmission | undefined;
  const beforeWrite = async (): Promise<void> => {
    if (admission === 'perform') return;
    admission = await hand.admit();
    if (admission !== 'perform') throw new Error('the first message is not to be typed any more');
  };
  const queued = async (): Promise<'typed' | 'taken' | 'no'> => {
    if (!hand.busy || runner.queue === undefined) return 'no';
    try {
      return (await runner.queue(handle, text, ferret, { beforeWrite })) === 'typed' ? 'typed' : 'taken';
    } catch (error) {
      // No key went and its turn may have ended meanwhile: its prompt is tried.
      if (admission === undefined && runnerDeliveryFailure(error)?.kind === 'not_ready') return 'no';
      throw error;
    }
  };
  try {
    const outcome = await queued();
    if (outcome === 'typed') return 'unsure';
    if (outcome === 'no')
      await typePointer(
        hand.stopFirst.over(runner, ferret),
        handle,
        { text, beforeWrite },
        hand.stands,
        hand.pause,
        ferret,
      );
    // A runner that did not ask first has typed all the same: it is written down now, never offered again.
    await beforeWrite();
    await hand.settle();
    return 'sent';
  } catch {
    if (admission === undefined) return 'not-sent';
    return admission === 'perform' ? 'unsure' : 'gone';
  }
}
