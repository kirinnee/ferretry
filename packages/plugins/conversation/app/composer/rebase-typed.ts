/**
 * A KEY TYPED BEFORE THE BOX HAS DRAWN WORDS THAT WERE WRITTEN INTO IT FROM OUTSIDE (a refused send gives its words back, dictation puts words in, a
 * chip, an answer put back) must land IN them, never over them. The box is drawn a moment after such a write; a key in that moment arrives with
 * the text the field still SHOWS plus the letter, and taking that whole text as the new draft threw the written words away, from the box and from
 * the saved draft ("first words" gone, "and thenx" left).
 *
 * Pure. The edit the key made is read as the difference between what the field showed and what it holds now (the part both share at the
 * front and at the back is untouched), and put into the text that was written, at the place where the shown text stands inside it.
 */

/** The draft after the key, and where the caret goes; `undefined` when the written text does not hold the shown one (nothing can be placed: the key stands alone). */
export interface Rebased {
  readonly text: string;
  readonly caret: number;
}

/**
 * @param shown the text the field showed when the words were written (and still shows: it was not drawn yet)
 * @param typed the text the field holds now, after the key
 * @param written the text that was written from outside, still to be drawn
 */
export function rebaseTyped(shown: string, typed: string, written: string): Rebased | undefined {
  if (shown === written) return undefined;
  // An empty box that received words: the key goes behind them.
  const at = shown === '' ? written.length : written.indexOf(shown);
  if (at < 0) return undefined;
  let front = 0;
  while (front < shown.length && front < typed.length && shown[front] === typed[front]) front += 1;
  let back = 0;
  while (
    back < shown.length - front &&
    back < typed.length - front &&
    shown[shown.length - 1 - back] === typed[typed.length - 1 - back]
  )
    back += 1;
  const removed = shown.length - front - back;
  const inserted = typed.slice(front, typed.length - back);
  const from = at + front;
  return {
    text: written.slice(0, from) + inserted + written.slice(from + removed),
    caret: from + inserted.length,
  };
}
