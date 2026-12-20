import type { SpeakerLock } from './lock.ts';
import type { ScoredWindow } from './reading.ts';

/** Learning again with a print thrown away: every window of the open turn is the thrown voice, so a bare stop in it is not vouched for (no windows: it is). */
export function thrownVoice(
  lock: SpeakerLock | undefined,
  embeds: readonly { readonly embedding: Float32Array }[],
  windows: readonly ScoredWindow[],
): boolean {
  if (lock === undefined || !lock.relearning || embeds.length === 0) return false;
  return embeds.every((window, at) => windows[at]?.label === 'other' && lock.matchesThrown(window.embedding));
}
