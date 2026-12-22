/**
 * The words of "Install speech now?" that say what leaves the machine and what the install costs. They are the same
 * sentences Settings › Voice › Voice mode says (`voice-mode-settings.tsx`), word for word; a test reads both so neither can
 * drift.
 */
import type { VoiceEngineView } from '../../../contract/engine.ts';

/** `712 MB`, the way Settings says a download. */
export const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000).toLocaleString('en-US')} MB`;

/** Where the person's voice goes. */
export const speechPrivacySentence = (machine: string): string =>
  `Your voice goes only to ${machine}, encrypted end to end, and is turned into words there.`;

/** What the install downloads and what it holds in memory while talking (the small engine measured less). */
export const speechSizeSentence = (view: Pick<VoiceEngineView, 'sizeBytes' | 'choice'>): string =>
  `Installing downloads ${megabytes(view.sizeBytes)} once, and ${
    view.choice?.selected === 'google-small'
      ? 'its transcriber measured about 440 MiB of memory (voice detection runs beside it and is not in that figure)'
      : 'uses up to about 1.8 GB of memory'
  } only while you are talking: it lets go of it after 10 idle minutes.`;
