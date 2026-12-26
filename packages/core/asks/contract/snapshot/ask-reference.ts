/**
 * How an ask (an agenda item, `A3`) is cited in text: the ONE place the attention sigil is spelled.
 *
 * `^A3`. Not `!A3`: a line that starts with `!` is a shell command in Claude Code and Codex, which has
 * swallowed a reference before. Every emitter formats through {@link askReference}; the reference grammar
 * (`packages/app/src/references/grammar.ts`, docs/reference-standard.md) imports the same constants.
 */

/** The sigil every emitter writes. */
export const ASK_REFERENCE_SIGIL = '^';

/** The sigil texts written before the change still carry. READ as an alias, never written. */
export const ALIAS_ASK_REFERENCE_SIGIL = '!';

/** `A3` → `^A3`. */
export const askReference = (id: string): string => `${ASK_REFERENCE_SIGIL}${id}`;

/**
 * A regex character class (for the `u` flag) matching either sigil: what a READER accepts. Writers use
 * {@link askReference} only.
 */
export const ASK_REFERENCE_SIGIL_CLASS = `[${[ASK_REFERENCE_SIGIL, ALIAS_ASK_REFERENCE_SIGIL]
  .map(sigil => sigil.replace(/[\\\]^-]/gu, '\\$&'))
  .join('')}]`;

const LEADING_SIGIL = new RegExp(`^(?:\\?|${ASK_REFERENCE_SIGIL_CLASS})`, 'u');

/**
 * How a TOPIC is cited: `#T12` (owner, 26 Dec 2026: "topic should use a different sigil"). A topic is kept among the asks under an ask's
 * number, so `#T12` IS `A12`: nothing is stored or sent differently, and an old `^A12` in a text still names the same topic.
 */
export const TOPIC_REFERENCE_SIGIL = '#';

/** The body of a topic's token, for the grammar: `T` and the number. */
export const TOPIC_REFERENCE_BODY = 'T[1-9][0-9]*';

/** `A12` → `#T12`. */
export const topicReference = (id: string): string => `${TOPIC_REFERENCE_SIGIL}T${id.slice(1)}`;

const TOPIC_WORD = new RegExp(`^${TOPIC_REFERENCE_SIGIL}?(${TOPIC_REFERENCE_BODY})$`, 'u');

/** `#T12` or `T12` → `A12`, the id the topic is kept under; `undefined` for anything else. */
export const askIdOfTopicReference = (value: string): string | undefined => {
  const body = TOPIC_WORD.exec(value.trim())?.[1];
  return body === undefined ? undefined : `A${body.slice(1)}`;
};

/** How a topic is written in a command: a shell drops an unquoted `#T12` and everything behind it before `fy` sees it. */
const TOPIC_WORD_HELP =
  'write it like T12, without the sign, or put it in quotes: "#T12" (a shell drops a bare # and all behind it)';

/** What a person typed as an ask id, minus its sigil: `^A3`, the legacy `!A3` or the older `?A3` all read as `A3`, and a topic's `#T3` or `T3` too. */
export const stripAskReferenceSigil = (value: string): string =>
  askIdOfTopicReference(value) ?? value.trim().replace(LEADING_SIGIL, '');

/** The topic a command names (`T12`, `"#T12"`, `A12`, `^A12`, small letters too) as its id. None, or another word, is refused: it is never guessed. */
export const requireTopicId = (word: string | undefined): string => {
  const said = word?.trim() ?? '';
  const id = stripAskReferenceSigil(said.toUpperCase());
  if (/^A[1-9][0-9]{0,14}$/u.test(id)) return id;
  throw new Error(`${said === '' ? 'no topic is named' : `"${said}" is no topic`}: ${TOPIC_WORD_HELP}`);
};
