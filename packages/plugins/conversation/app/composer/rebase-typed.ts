/**
 * A KEY TYPED BEFORE THE BOX HAS DRAWN WORDS THAT WERE WRITTEN INTO IT FROM OUTSIDE (a refused send gives its words back, dictation, a chip, an answer
 * put back, a recalled message, another device) must land WITH them, never over them. The box is drawn a moment after such a write; a key in that
 * moment arrives with the text the field still SHOWS plus the letter, and taking that whole text as the new draft threw the written words away, from
 * the box and from the saved draft ("first words" gone, "and thenx" left), or brought words that had left the box (a sent message) back with the key.
 *
 * Pure. Two edits were made to the same shown text: the WRITE (shown to written) and the KEY (shown to typed). Where the written text ENDS with the
 * shown one (words given back stand in front of it) or BEGINS with it, the key's whole result stands there. Anywhere else the key's edit is laid
 * over the write's by the shared draft's own rule (`transformTextOps`), so a recalled message keeps its place and the letters typed go behind it,
 * a box emptied by a send takes the new letter alone, and a write in the middle leaves the key where it was typed.
 */
import { applyTextOp, diffToTextOp, transformTextOps } from '../../contract/index.ts';

/** The draft after the key, and where the caret goes. */
export interface Rebased {
  readonly text: string;
  readonly caret: number;
}

/**
 * @returns `undefined` only when there is nothing to do (the box already shows the written words)
 * @param shown the text the field showed when the words were written (and still shows: it was not drawn yet)
 * @param typed the text the field holds now, after the key
 * @param written the text that was written from outside, still to be drawn
 * @param caret where the field's caret stands in `typed`
 */
export function rebaseTyped(shown: string, typed: string, written: string, caret = typed.length): Rebased | undefined {
  if (shown === written) return undefined;
  const at = written.endsWith(shown) ? written.length - shown.length : written.startsWith(shown) ? 0 : -1;
  if (at >= 0) return { text: written.slice(0, at) + typed + written.slice(at + shown.length), caret: at + caret };
  const [mine] = transformTextOps(diffToTextOp(shown, typed), diffToTextOp(shown, written));
  const text = applyTextOp(written, mine);
  // The caret goes behind what the key put in (or stays where the write left it for a key that only deleted).
  let out = 0;
  let behind: number | undefined;
  for (const part of mine) {
    if (typeof part === 'number') {
      if (part > 0) out += part;
    } else {
      out += part.length;
      behind = out;
    }
  }
  return { text, caret: behind ?? Math.min(out, text.length) };
}
