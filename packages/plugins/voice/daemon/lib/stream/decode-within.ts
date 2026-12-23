import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { HeardWord, VoiceTurn } from '../../../contract/index.ts';
import { StreamTimeout } from './refusals.ts';
import { SECOND } from './samples.ts';

/** What a turn's final decode may take before the turn is given up, whatever its length: a late turn is sent late, not lost. */
export const FINAL_BASE_MS = 20_000;

/** What a turn's end may take: a base, and half the turn's own length again. */
const finalBudget = (samples: number): number => FINAL_BASE_MS + ((samples / SECOND) * 1000) / 2;

/**
 * The rest of the audio and the end of the turn, within a budget. A turn that does not answer in time is GIVEN UP, not left
 * running: `giveUp` frees its stream at once (the engine ends what is stuck), so the next turn is not made to wait behind it.
 */
export async function decodeWithin(
  clock: Pick<Clock, 'after'>,
  stream: () => Promise<VoiceTurn>,
  giveUp: () => void,
  audio: Float32Array,
  turnSamples: number,
): Promise<{ readonly text: string; readonly words?: readonly HeardWord[] | undefined }> {
  let timer: (() => void) | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = clock.after(milliseconds(finalBudget(turnSamples)), () => reject(new StreamTimeout()));
  });
  const work = (async () => {
    const turn = await stream();
    if (audio.length > 0) await turn.push(audio);
    return await turn.finish();
  })();
  // A late failure of work that was given up is not news.
  work.catch(() => undefined);
  try {
    return await Promise.race([work, late]);
  } catch (error) {
    if (error instanceof StreamTimeout) giveUp();
    throw error;
  } finally {
    timer?.();
  }
}
