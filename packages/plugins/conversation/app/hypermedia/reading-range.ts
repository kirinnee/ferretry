import type { ReadingMark } from '../../contract/index.ts';

/**
 * WHERE IN A SPOKEN LINE THE VOICE HAS GOT TO. The voice reads a reply a sentence at a time, so the mark names the sentence being
 * said (`mark.text`) and how far into it the voice is; a line is drawn from its own words, which hold that sentence (and the ones
 * before it). This finds the sentence in the line and returns how far the line has been said: everything up to the mark's word.
 *
 * `null` when the mark is not in this line (another line is being read, or the sentence is worded differently on screen, which
 * leaves the line drawn plain rather than marked wrong). The first place the sentence occurs wins. Pure and total.
 */
export function readEnd(line: string, mark: ReadingMark | null): number | null {
  if (mark === null) return null;
  const folded = mark.text.replace(/\s+/gu, ' ').trim();
  // The voice's sentence ends in a pause mark it may have added; the line need not have it.
  const bare = folded.replace(/[.!?…]+$/u, '');
  if (bare === '') return null;
  const at = line.indexOf(bare);
  if (at === -1) return null;
  const into = Math.max(0, Math.min(Number.isFinite(mark.charEnd) ? Math.trunc(mark.charEnd) : 0, bare.length));
  return at + into;
}
