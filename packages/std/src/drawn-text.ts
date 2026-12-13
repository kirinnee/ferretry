/**
 * WHETHER A TERMINAL COMPOSER SHOWS EXACTLY THE TEXT THAT WAS TYPED — wrapped, never edited.
 *
 * A TUI draws a long line over several rows, breaking at a space or, for a word longer than the row, inside it; the
 * reader trims each row. So the ONLY difference the drawing may make is a row break: where the typed text had a run
 * of whitespace (one break for a space, the same number of breaks for a run that held newlines), or inside a word
 * (one break). Every other character, whitespace included, must be the typed one: "item 123 456" is not "item 123456".
 *
 * It exists for text the daemon presses Enter on again after a harness put it back into the composer (the mailbox's
 * taken-back send, and the terminal's last check before that key). Ignoring all whitespace there submitted a person's
 * edited draft as the daemon's own (review of PR 3357, 2026-12-13): text that differs in any way is the person's.
 *
 * DECLARED RESIDUAL: a break drawn at a row's end cannot tell a wrap from a person's own edit made exactly there (a
 * space deleted where the row wraps anyway, or replaced by a typed newline). Nothing in the drawing tells those apart.
 */

const GAP = /\s+/uy;

function gapAt(value: string, at: number): string {
  GAP.lastIndex = at;
  return GAP.exec(value)?.[0] ?? '';
}

const newlines = (gap: string): number => gap.split('\n').length - 1;

export function sameTypedText(drawn: string, typed: string): boolean {
  const shown = drawn.normalize('NFC').trim();
  const text = typed.normalize('NFC').trim();
  if (shown === '') return false;
  let at = 0;
  let on = 0;
  while (at < text.length || on < shown.length) {
    const textGap = gapAt(text, at);
    const shownGap = gapAt(shown, on);
    if (shownGap.includes('\n')) {
      // A row break: where the text had whitespace, or inside a word (none); never a blank row the text did not have.
      const breaks = newlines(textGap);
      if (breaks === 0 ? newlines(shownGap) !== 1 : newlines(shownGap) !== breaks) return false;
    } else if (shownGap !== textGap) return false;
    else if (shownGap === '') {
      if (at >= text.length || on >= shown.length || text[at] !== shown[on]) return false;
      at += 1;
      on += 1;
      continue;
    }
    at += textGap.length;
    on += shownGap.length;
  }
  return true;
}
