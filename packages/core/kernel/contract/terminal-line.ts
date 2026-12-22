/**
 * One line of somebody else's words made safe to print on a terminal or in a line of text.
 *
 * A ferret writes the sentences (and key paths) that say what waits for the owner. One that carries an escape code, a
 * carriage return, a line break or a bidi mark could draw a line of ours ("confirm it: curl …") or hide one. Control
 * characters (the C0 and C1 ranges, DEL, NEL and the Unicode line and paragraph separators) become a space; invisible
 * direction, zero-width and word-joiner marks are dropped; runs of spaces collapse; the ends are trimmed. Pure and
 * total: any string in, one plain line out. Never throws, never returns a newline.
 */
export const terminalLine = (text: string): string =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, ' ')
    .replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu, '')
    .replace(/ {2,}/gu, ' ')
    .trim();
