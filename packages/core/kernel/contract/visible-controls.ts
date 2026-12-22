/**
 * Text for a TERMINAL with its control characters made visible. A file's comment can carry `ESC[1A ESC[2K` (cursor up, erase
 * line) and paint over the line above it; shown as `\x1b[1A\x1b[2K` it is only text. Line breaks (`\n`, a `\r\n` pair) and tabs
 * stay, so the file still reads as lines. Every other C0 and C1 control, DEL, the Unicode line and paragraph separators and
 * the invisible direction and zero-width marks become `\xNN` (or `\uNNNN`). Pure and total; text with none of those comes
 * back as it was. Only for what goes to a terminal: a pipe and a file get the daemon's bytes.
 */

/** A character shown as an escape: control, DEL, C1, a line or paragraph separator, or an invisible mark. */
const isHidden = (code: number): boolean =>
  code <= 0x1f ||
  (code >= 0x7f && code <= 0x9f) ||
  code === 0x2028 ||
  code === 0x2029 ||
  code === 0x061c ||
  (code >= 0x200b && code <= 0x200f) ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2060 && code <= 0x2069) ||
  code === 0xfeff;

const escapeOf = (code: number): string =>
  code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`;

export const visibleControls = (text: string): string => {
  let out = '';
  const chars = [...text];
  for (const [index, char] of chars.entries()) {
    const code = char.codePointAt(0) ?? 0;
    const keep = code === 0x0a || code === 0x09 || (code === 0x0d && chars[index + 1] === '\n');
    out += keep || !isHidden(code) ? char : escapeOf(code);
  }
  return out;
};

/**
 * JSON text for a TERMINAL. `JSON.stringify` already writes every C0 control as `\u00XX` inside a string, but leaves DEL, the C1
 * controls, U+2028 / U+2029 and the invisible direction and zero-width marks as they are, and a terminal obeys some of those.
 * Each becomes the JSON escape `\uXXXX` (still valid JSON, still the same value); the line breaks and tabs OF THE LAYOUT stay.
 */
export const visibleJson = (json: string): string => {
  let out = '';
  for (const char of json) {
    const code = char.codePointAt(0) ?? 0;
    out += code === 0x0a || code === 0x09 || !isHidden(code) ? char : `\\u${code.toString(16).padStart(4, '0')}`;
  }
  return out;
};

/** Whether stdout is a terminal. STDOUT alone decides (`stdoutIsTty`); a world that does not say falls back to its `isTty`, never to "not a terminal". */
export const outputIsTerminal = (io: { readonly isTty: boolean; readonly stdoutIsTty?: boolean }): boolean =>
  io.stdoutIsTty ?? io.isTty;
