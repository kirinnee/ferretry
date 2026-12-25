/**
 * WHETHER A NEW FILE IS THE CONVERSATION THE FERRET WENT ON IN, proved by what Ferretry itself typed: the judgment, pure.
 *
 * A Claude that writes no `derived-from` record (a custom endpoint, an API key, 2.1.337) starts a `/clear` conversation with a
 * file that says nothing about where it came from, so `judgeFollowed` can only wait and then say no, and every message after
 * the `/clear` is read in the OLD file for ever. But a message THIS ferret was sent is typed by Ferretry itself, so its text
 * is known: a new file in the ferret's own project folder whose user records hold that very text, begun only after the held
 * conversation stopped growing, is this ferret's own (the part also demands that it is the ONLY such file nobody else holds).
 * Anything short of that is a no. The text is the proof; the hook's report only says which file to look at.
 */

/** Texts Ferretry typed into this ferret's pane, newest last, with the instant (ms) each was typed. */
export interface TypedText {
  readonly text: string;
  readonly at: number;
}

/** How long a typed text may be told apart from a typed-by-hand one: a text older than this proves nothing. */
export const TYPED_TEXT_TTL_MS = 10 * 60 * 1000;

/** How many texts are remembered per ferret (the last few: a burst, then the `/clear`). */
export const TYPED_TEXTS_KEPT = 4;

/** The grace between the held conversation's last write and the new file's first record: clocks and a write that lands as the next begins. */
const SETTLE_SLACK_MS = 2_000;

/** The plain text of a user record: a string, or the text blocks of a list. Tool results and meta records have none. */
function userText(record: Record<string, unknown>): string | undefined {
  if (record.type !== 'user' || record.isMeta === true) return undefined;
  const message = record.message;
  if (typeof message !== 'object' || message === null) return undefined;
  const { role, content } = message as { role?: unknown; content?: unknown };
  if (role !== 'user') return undefined;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content as unknown[]) {
    const { type, text } = (block ?? {}) as { type?: unknown; text?: unknown };
    if (type === 'tool_result') return undefined;
    if (type === 'text' && typeof text === 'string') parts.push(text);
  }
  return parts.length === 0 ? undefined : parts.join('\n').trim();
}

export type TypedJudgement = { readonly proved: true } | { readonly proved: false; readonly why: string };

/**
 * `records` are the front of the reported file; `heldModifiedMs` is when the held conversation's file was last written; `typed`
 * are the texts typed lately (already limited to the time to live).
 */
export function judgeFollowedByTyped(input: {
  readonly records: readonly Record<string, unknown>[];
  readonly typed: readonly TypedText[];
  readonly heldModifiedMs: number;
}): TypedJudgement {
  const { records, typed, heldModifiedMs } = input;
  if (typed.length === 0) return { proved: false, why: 'nothing Ferretry typed lately says whose file this is' };
  const wanted = new Set(typed.map(entry => entry.text.trim()).filter(text => text !== ''));
  const said = records.map(userText).filter((text): text is string => text !== undefined && text !== '');
  if (!said.some(text => wanted.has(text)))
    return { proved: false, why: 'the file holds no message Ferretry typed into this ferret' };
  const firstAt = records
    .map(record => (typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN))
    .find(at => Number.isFinite(at));
  if (firstAt === undefined) return { proved: false, why: 'the file’s first record has no time' };
  if (!Number.isFinite(heldModifiedMs)) return { proved: false, why: 'the held conversation’s last write has no time' };
  if (heldModifiedMs > firstAt + SETTLE_SLACK_MS)
    return { proved: false, why: 'the held conversation was written after this file began, so both are alive' };
  return { proved: true };
}
