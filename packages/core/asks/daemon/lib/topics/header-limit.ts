/**
 * THE LIMIT OF A HEADER (pure). A header is the one-line words a reader scans before opening anything: a topic's `premise`, an item's
 * `about`. A topic's `context` stands beside them and has 2 to 3 short sentences: enough for somebody who knows nothing of it. It says what the thing IS, never the news or the answer, so one short line holds it; the rest goes on
 * a page of the topic (tabs) or, for an item, in `where` or a tab.
 *
 * The routes call {@link headerProblem} for a write a FERRET sends, before anything is stored. It is never called for the owner nor
 * for a daemon part that raises through the service (Board, Loops, Warden, Logins, MCP): nobody would read a refusal at night. A
 * topic or item stored long before the limit still reads and is answered; only writing it back long is refused.
 */

/** The most characters of a header, counted on its trimmed text. */
const MAX_HEADER = 160;

/** The most characters of a topic's context (an item's context has more: it is read alone, a topic has its pages beside it). */
const MAX_TOPIC_CONTEXT = 320;

/** The word a ferret writes for a part that is not useful this time (the item schema's own word). */
const NOT_NEEDED = 'not-needed';

/** What a header may be named: a topic's premise or context, an item's about. */
type HeaderName = 'premise' | 'context' | 'about';

/** Where the rest of a header goes: an item's `about` has `where` and its tabs, a topic has its pages. */
const REST_OF = (name: string): string =>
  name === 'about' ? 'put the rest in `where` or a tab' : 'put the rest on a page (tabs)';

/** How a topic's context is too long; it may stand on more than one line. */
const contextTooLong = (value: string): string | undefined => {
  const { length } = value.trim();
  return length > MAX_TOPIC_CONTEXT ? `${length} characters` : undefined;
};

/** How a header is too long, in the words of the sentence ("412 characters", "2 lines", "205 characters on 2 lines"); undefined when it fits. */
function tooLong(value: string): string | undefined {
  const text = value.trim();
  if (text === NOT_NEEDED) return undefined;
  const lines = text.split(/\r\n|\r|\n/u).length;
  const long = text.length > MAX_HEADER;
  if (!long && lines === 1) return undefined;
  if (long && lines === 1) return `${text.length} characters`;
  if (!long) return `${lines} lines`;
  return `${text.length} characters on ${lines} lines`;
}

/**
 * One plain sentence about every header of `headers` that is too long (over {@link MAX_HEADER} characters, or more than one line; a context over {@link MAX_TOPIC_CONTEXT}), or
 * `undefined` when all fit. It names each part with its length and says what to do, so a ferret can fix them all in one try:
 *
 *     premise is 412 characters: a header of one short line (160 at most); put the rest on a page (tabs)
 *     context is 412 characters: 2 to 3 short sentences (320 at most); put the rest on a page (tabs)
 *
 * The word `not-needed` passes, and so does an empty (or blank) part: a topic's context may be empty. A part given as `undefined` is
 * not a part.
 */
export function headerProblem(headers: Readonly<Partial<Record<HeaderName, string | undefined>>>): string | undefined {
  const found: { readonly name: string; readonly how: string }[] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || name === 'context') continue;
    const how = tooLong(value);
    if (how !== undefined) found.push({ name, how });
  }
  const context = headers.context === undefined ? undefined : contextTooLong(headers.context);
  const said =
    context && `context is ${context}: 2 to 3 short sentences (${MAX_TOPIC_CONTEXT} at most); ${REST_OF('context')}`;
  if (found.length === 0) return said;
  const parts = found.map(each => `${each.name} is ${each.how}`).join(', ');
  const remedies = [...new Set(found.map(each => REST_OF(each.name)))].join(' / ');
  const header = `${parts}: a header of one short line (${MAX_HEADER} at most); ${remedies}`;
  return said === undefined ? header : `${header}; ${said}`;
}
