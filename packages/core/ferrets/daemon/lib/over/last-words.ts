import {
  OVER_LAST_WORDS_CUT,
  OVER_LAST_WORDS_MAX,
  type TranscriptEntry,
  type WaitedAnswer,
  WaitedAnswerSchema,
} from '../../../contract/index.ts';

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
 * At most {@link OVER_LAST_WORDS_MAX} UTF-16 units (what the answer's schema counts), from the END of the text: a longer one
 * starts with {@link OVER_LAST_WORDS_CUT} and keeps its last words. The cut never falls inside a surrogate pair: a pair that
 * would be split is left out whole.
 */
export function endBounded(text: string): string {
  if (text.length <= OVER_LAST_WORDS_MAX) return text;
  let from = text.length - (OVER_LAST_WORDS_MAX - OVER_LAST_WORDS_CUT.length);
  const unit = text.charCodeAt(from);
  if (unit >= 0xdc00 && unit <= 0xdfff) from += 1;
  return `${OVER_LAST_WORDS_CUT}${text.slice(from)}`;
}

/**
 * What the route answers: the word as the schema allows it. Last words that do not fit are left out, never the word "over": an
 * answer the schema refused would be a 500 that a wait cannot tell from a daemon that is down.
 */
export function fitted(answer: WaitedAnswer): WaitedAnswer {
  const parsed = WaitedAnswerSchema.safeParse(answer);
  if (parsed.success) return parsed.data;
  return WaitedAnswerSchema.parse({
    asked: answer.asked,
    over: answer.over === null ? null : { since: answer.over.since },
  });
}
