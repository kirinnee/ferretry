/**
 * The line net of a component's text (an instructions or hooks file): each line the write rule still refuses once the
 * cutter has had its say is replaced by one plain sentence, so no line shown is one the write rule would refuse.
 *
 * Pure.
 */
import { findFlagSecrets, rawTextHoldsSecret } from '@ferretry/std/credential-words';
import { answeredOnce } from './answered-once.ts';
import { hooksDocumentRefusedLines } from './hooks-document-net.ts';

/** What a hidden value is replaced by in a component's text. */
export const HIDDEN_TEXT = '‹hidden›';

/** What stands in place of a line of an instructions or hooks text that the write rule still refuses after the cut. */
export const WITHHELD_LINE = `${HIDDEN_TEXT}: this line is not shown because it looks like it holds a secret; it stays as written in the file`;

/**
 * The line net of a component's text: after `redactText` (in catalog.ts), each line (cut at `\n`, the unit the write
 * rule reads) that the write rule's text test (`rawTextHoldsSecret`) still refuses is replaced by {@link WITHHELD_LINE}, so no
 * line shown is one the write rule would refuse and every other line stays as the cut left it. A line is judged alone,
 * as the write rule judges it, and also by its parts when a lone `\r` splits it. Linear: each line is read once.
 */
export function netTextLines(text: string, mode: TextMode): { readonly text: string; readonly withheld: boolean } {
  let withheld = false;
  // A hooks file is a JSON document the write rule judges by its parsed values: the lines its refused paths stand on.
  const document = mode === 'hooks' ? hooksDocumentRefusedLines(text) : undefined;
  // An instructions text is also a VALUE (held in the component YAML): the write rule's flag test reads a string with
  // blanks as words, and a flag may end one line while its value starts the next. The test finds nothing in a text with
  // no `=`, no `:` and no word that starts with a dash, so a text without one is not asked.
  const flagged = (text: string): boolean =>
    mode === 'instructions' && FLAG_SHAPED.test(text) && findFlagSecrets({ text }).length > 0;
  // The line and the pair are asked in that order, and the pair only adds what the word before it brings: a word with no
  // `=`, `:` or leading dash names no key, flag or URL, so the pair holds nothing the line alone does not.
  const pairFlagged = (last: string, line: string): boolean =>
    last !== '' && FLAG_SHAPED.test(last) && flagged(`${last}\n${line}`);
  // A line is judged by what it says, and a text repeats its lines: each distinct line (and pair) is read once.
  const refusedText = answeredOnce(rawTextHoldsSecret);
  // The last word of the last line that held one: a flag, then blank lines, then its value is still a flag and its value.
  let before = '';
  const lines = text.split('\n').map((unit, index) => {
    const carriage = unit.endsWith('\r') ? '\r' : '';
    const line = carriage === '' ? unit : unit.slice(0, -1);
    const last = before;
    before = lastWordOf(line) || last;
    if (document === 'whole' || document?.has(index) === true) {
      withheld = true;
      return `${WITHHELD_LINE}${carriage}`;
    }
    // A lone `\r` is a line break to a reader, not to the write rule: the unit is refused whole, or by a part, and
    // each part it holds a secret in (all of them, when the whole is refused) is replaced, so the breaks stay.
    const whole = refusedText(line) || flagged(line) || pairFlagged(last, line);
    const parts = line.split('\r');
    if (!whole && (parts.length === 1 || !parts.some(part => refusedText(part)))) return unit;
    withheld = true;
    return `${parts.map(part => (whole || refusedText(part) ? WITHHELD_LINE : part)).join('\r')}${carriage}`;
  });
  return { text: lines.join('\n'), withheld };
}

/** What the flag test needs to find anything: a `=` or `:` (a pair, a header, a URL) or a word that starts with a dash (a flag). */
const FLAG_SHAPED = /[=:]|(?:^|\s)-/u;

/** What a text is read as: prose of an instructions file, a hooks JSON document, or any other text. */
export type TextMode = 'instructions' | 'hooks' | 'plain';

/** The last blank-separated word of a line, `''` for a blank one (read from the end, once). */
function lastWordOf(line: string): string {
  let end = line.length;
  while (end > 0 && line.charAt(end - 1).trim() === '') end -= 1;
  let start = end;
  while (start > 0 && line.charAt(start - 1).trim() !== '') start -= 1;
  return line.slice(start, end);
}
