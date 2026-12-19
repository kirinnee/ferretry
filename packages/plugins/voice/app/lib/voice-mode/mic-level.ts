/**
 * THE MICROPHONE'S LEVEL for the waveform in the composer: how loud the sound this device sends is, 0 (silence) to 1. It is
 * measured from the very samples that leave (a muted microphone sends zeros, so it reads 0 and the waveform goes flat), never
 * from a timer, so the waveform moves only when something is being picked up.
 */
import { displayLevel as meterLevel } from '../../components/input-waveform.tsx';

/** The loudness (RMS, 0..1) of one unit of 16-bit samples. */
export function unitRms(samples: Int16Array): number {
  if (samples.length === 0) return 0;
  let squares = 0;
  for (const sample of samples) {
    const unit = sample / 32768;
    squares += unit * unit;
  }
  return Math.sqrt(squares / samples.length);
}

/** The same display mapping the dictation meter uses: a noise gate keeps silence flat, speech reads clearly. */
export const displayLevel = meterLevel;
