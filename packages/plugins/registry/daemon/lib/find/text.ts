/**
 * A list's text is OUTSIDE TEXT. Before the index keeps it, it becomes one bounded line with nothing in it a person
 * cannot see; what is left is shown as text, never run or rendered as markup.
 */
import { HIDDEN_IN_LINE } from '../../../contract/wire/shared-registry.ts';

const HIDDEN = new RegExp(HIDDEN_IN_LINE.source, 'gu');

/** `raw` as one plain line of at most `max` characters, or undefined when nothing readable is left. */
export function cleanLine(raw: unknown, max: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  // Cut before the passes over it, so a huge string costs no more than a long one.
  const line = raw
    .slice(0, max * 4)
    .toWellFormed()
    .replace(/\s+/gu, ' ')
    .replace(HIDDEN, '')
    .trim();
  const cut = line.slice(0, max);
  // Never half of a surrogate pair at the end.
  const last = cut.charCodeAt(cut.length - 1);
  const whole = last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
  return whole.trimEnd() || undefined;
}

/** How names and searches are compared: one spelling for each character, no case. */
export const fold = (text: string): string => text.normalize('NFKC').toLowerCase();
