/**
 * THE WORDS A PASSKEY WINDOW SHOWS FOR ONE CHANGE: pure, one rule for every place that asks (Gate's loosening act, Settings › Files).
 *
 * Each line is flattened (a line break, tab or other control character inside a name becomes a space; bidi and zero-width characters,
 * which can turn the order of the shown text round or hide part of it, are taken out), so a name cannot make a line of its own or
 * reorder what is read. A line is NEVER cut: the END of an address says whose it is. When not every line fits, the last line says
 * how many are left out and that they are on the page, so the window never claims to list what it does not. A first line that does
 * not fit is replaced whole by a sentence that sends the person to the page.
 */

/** The most characters the words hold, prefix included (`StepUpDemandSchema.summary`). */
export const APPROVAL_WORDS_MAX = 256;

/** Shown instead of a first line that cannot fit whole. */
export const APPROVAL_WORDS_TOO_LONG =
  'a change whose words are too long for this window. Read them on the page before you confirm';

const INVISIBLE = new Set([0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0xfeff]);

const flat = (text: string): string =>
  [...text]
    .map(char => {
      const code = char.codePointAt(0) ?? 0;
      if (INVISIBLE.has(code) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2060 && code <= 0x2069)) return '';
      return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 ? ' ' : char;
    })
    .join('')
    .replace(/ {2,}/gu, ' ')
    .trim();

const more = (left: number): string => `and ${String(left)} more, listed on the page`;

export interface ApprovalWordsOptions {
  /** What every result starts with (it counts toward the maximum). */
  readonly prefix?: string;
  /** Between two lines: a line break for a window, a space for one sentence. */
  readonly separator?: string;
  readonly max?: number;
}

/** The words for these lines, or `undefined` when there are none. */
export function approvalWords(
  lines: readonly (string | undefined)[],
  { prefix = '', separator = '\n', max = APPROVAL_WORDS_MAX }: ApprovalWordsOptions = {},
): string | undefined {
  const kept = lines.map(line => flat(line ?? '')).filter(line => line !== '');
  if (kept.length === 0) return undefined;
  const make = (shown: readonly string[], left: number): string =>
    `${prefix}${[...shown, ...(left === 0 ? [] : [more(left)])].join(separator)}`;
  for (let count = kept.length; count >= 1; count -= 1) {
    const words = make(kept.slice(0, count), kept.length - count);
    if (words.length <= max) return words;
  }
  return `${prefix}${APPROVAL_WORDS_TOO_LONG}`;
}
