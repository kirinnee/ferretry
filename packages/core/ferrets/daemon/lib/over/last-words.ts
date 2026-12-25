import { OVER_LAST_WORDS_CUT, OVER_LAST_WORDS_MAX, type TranscriptEntry } from '../../../contract/index.ts';

/**
 * The newest text the AGENT itself said, from its transcript entries (oldest first): the last `assistant` entry that holds any
 * words. A tool call, a tool result or a system line after it is not words, so a turn that ended on a tool still gives the text
 * said before it. `undefined` when the agent said none. Never read from a screen: an idle pane shows an input box, status lines
 * and a grey suggestion, none of which the agent said.
 */
export function newestAgentText(entries: readonly TranscriptEntry[]): string | undefined {
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    const entry = entries[at];
    if (entry?.role !== 'assistant') continue;
    const text = entry.text?.trim();
    if (text !== undefined && text !== '') return text;
  }
  return undefined;
}

/**
 * At most {@link OVER_LAST_WORDS_MAX} characters, counted from the END of the text: a longer one starts with
 * {@link OVER_LAST_WORDS_CUT} and keeps its last words. Counted in code points, so no pair of a surrogate is cut in half.
 */
export function endBounded(text: string): string {
  const points = Array.from(text);
  if (points.length <= OVER_LAST_WORDS_MAX) return text;
  const room = OVER_LAST_WORDS_MAX - OVER_LAST_WORDS_CUT.length;
  return `${OVER_LAST_WORDS_CUT}${points.slice(-room).join('')}`;
}
