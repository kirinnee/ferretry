/**
 * THE FIRST LINE OF A MESSAGE NO PERSON TYPED (docs/ferret-messages.md): it says so to the ferret that reads it, and the chat reads it back to draw the
 * message as what it is. Written and read here alone, so the two cannot drift apart.
 *
 * It is ONE line, and the message begins on the next, as under a ferret's banner (`peerEnvelopePreamble`). The reader takes off only what the writer
 * wrote: any other line in brackets is the sender's own words.
 */

/** Where such a message comes from. */
export type AutomaticSource =
  /** A script of this ferret: typed in its terminal, run as its job, or in a command Ferretry runs for it. */
  | { readonly kind: 'script'; readonly ferret: string }
  /** A script on this computer that is nobody's: a timer, a pipe, a shell with no terminal. */
  | { readonly kind: 'computer' }
  /** Ferretry itself, and which part of it. */
  | { readonly kind: 'ferretry'; readonly part?: string };

const HEAD = '[automatic message · from ';
const TAIL = ' · not typed by the owner]\n';
const COMPUTER = 'a script on this computer';
const SCRIPT = 'a script of ';
const FERRETRY = 'Ferretry';

/** A name that would end the line or the bracket early is written without those signs: the line always reads back. */
const plain = (name: string): string => name.replace(/[\s[\]()·]+/gu, ' ').trim();

const wordsOf = (source: AutomaticSource): string => {
  if (source.kind === 'computer') return COMPUTER;
  if (source.kind === 'script') return `${SCRIPT}${plain(source.ferret)}`;
  return source.part === undefined ? FERRETRY : `${FERRETRY} (${plain(source.part)})`;
};

/** The message with its first line. */
export const automaticMessage = (source: AutomaticSource, message: string): string =>
  `${HEAD}${wordsOf(source)}${TAIL}${message}`;

const sourceOf = (words: string): AutomaticSource | undefined => {
  if (words === COMPUTER) return { kind: 'computer' };
  if (words === FERRETRY) return { kind: 'ferretry' };
  const part = /^Ferretry \(([^()]+)\)$/u.exec(words)?.[1];
  if (part !== undefined) return { kind: 'ferretry', part };
  const ferret = words.startsWith(SCRIPT) ? words.slice(SCRIPT.length) : '';
  return ferret === '' ? undefined : { kind: 'script', ferret };
};

/** Where a message says it comes from, and what it says; `undefined` when it does not begin with that line. */
export function parseAutomaticMessage(
  text: string,
): { readonly source: AutomaticSource; readonly message: string } | undefined {
  const given = text.trimStart();
  const end = given.indexOf(TAIL);
  if (!given.startsWith(HEAD) || end < 0) return undefined;
  const words = given.slice(HEAD.length, end);
  const source = words.includes('\n') ? undefined : sourceOf(words);
  return source === undefined ? undefined : { source, message: given.slice(end + TAIL.length) };
}
