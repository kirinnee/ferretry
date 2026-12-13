/**
 * WHERE IN A CAPTION THE VOICE IS, WORD BY WORD. Two sources say it, and the better one wins:
 *
 *   - the engine's own word boundary (`onboundary`'s `charIndex`), which is exact when a voice fires it, and
 *   - an estimate from the time since the piece started, for a voice that fires none (many network voices on Android).
 *
 * Both give the same thing: `charEnd`, how far into the caption's text the words already said reach, always at the end of a
 * word. Pure and total: text in, a number back; nothing here reads a clock or keeps anything.
 */

/** Characters a voice says in a second at speed 1 (measured on Kokoro and the device voices: about 14 to 16). */
export const CHARS_PER_SECOND = 15;

/** Where the word that contains (or starts at) `index` ends in `text`; the text's end when `index` is past it. */
export function wordEndAt(text: string, index: number): number {
  const from = Math.max(0, Math.min(Math.trunc(index), text.length));
  const rest = text.slice(from);
  // The engine points at the START of the word it is on: that word is being said, so the mark reaches its end.
  const lead = /^\s*/u.exec(rest)?.[0].length ?? 0;
  const word = /^\S*/u.exec(rest.slice(lead))?.[0].length ?? 0;
  return from + lead + word;
}

/**
 * The end of the word a voice has reached `elapsedMs` after it began `text` at `rate` (1 = normal). Before the first word is
 * over it is the first word's end; at or past the whole text it is the text's length.
 */
export function estimateCharEnd(text: string, elapsedMs: number, rate: number): number {
  const speed = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const seconds = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs / 1000 : 0;
  const reached = Math.floor(seconds * CHARS_PER_SECOND * speed);
  return wordEndAt(text, Math.min(reached, text.length));
}
