/**
 * One line of somebody else's words made safe to print on a terminal or in a line of text.
 *
 * A ferret writes the sentences (and key paths) that say what waits for the owner. One that carries an escape code, a
 * carriage return, a line break or a bidi mark could draw a line of ours ("confirm it: curl …") or hide one. Control
 * characters (the C0 and C1 ranges, DEL, NEL and the Unicode line and paragraph separators) become a space; invisible
 * direction, zero-width and word-joiner marks are dropped; runs of spaces collapse; the ends are trimmed. Pure and
 * total: any string in, one plain line out. Never throws, never returns a newline.
 */

/** A character that would move the cursor, start a line or run a terminal command: shown as a space instead. */
const isControl = (code: number): boolean =>
  code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;

/** An invisible mark that bends how text reads (direction, zero width, word joiner, byte-order mark): dropped. */
const isInvisible = (code: number): boolean =>
  code === 0x061c ||
  (code >= 0x200b && code <= 0x200f) ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2060 && code <= 0x2069) ||
  code === 0xfeff;

export const terminalLine = (text: string): string => {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (isInvisible(code)) continue;
    out += isControl(code) ? ' ' : char;
  }
  return out.replace(/ {2,}/gu, ' ').trim();
};
