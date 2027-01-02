import { TERMINAL_NAME_ENV, TERMINAL_QUERY } from './terminal-hand.ts';

/**
 * THE FIRST LINE OF A MESSAGE NO PERSON TYPED (docs/ferret-messages.md): it says so to the ferret that reads it, and the chat reads it back to draw the
 * message as what it is. Written and read here alone, so the two cannot drift apart.
 *
 * A message of one line follows ON THE SAME LINE, so it stays one: a line is typed as it is, and more than one goes to some programs as a file to read,
 * which costs the ferret a step for six words. A longer message begins on the next line. The reader takes off only what the writer wrote: any other line
 * in brackets is the sender's own words.
 */

/** Where such a message comes from. */
export type AutomaticSource =
  /** A script of this ferret: typed in its terminal, run as its job, or in a command Ferretry runs for it. */
  | { readonly kind: 'script'; readonly ferret: string }
  /** A script on this computer that is nobody's: a timer, a pipe, a shell with no terminal. */
  | { readonly kind: 'computer' }
  /** Ferretry itself, and which part of it. */
  | { readonly kind: 'ferretry'; readonly part?: string };

/**
 * How a script's message is kept: the owner's, by way of this part. So it starts a stopped ferret and waits for nothing, as it always did, and is never
 * read as words the owner typed (`by.feature`). `name` is the ferret whose script it is; without one it is nobody's.
 */
export const SCRIPT_FEATURE = 'Script';

/** What `fy` adds to a send that nobody can have typed: its process has no terminal at all (a timer, a hook, a service). */
export const UNATTENDED_QUERY = 'unattended';

/**
 * Where a call was made, as `fy` knows it: the Ferretry terminal it was typed in, and that it has no terminal at all. The machine reads from it whose
 * script a message is that no ferret's own credential sent. A ferret's own call says neither: its credential names it.
 */
export const sentFrom = (
  env: Readonly<Partial<Record<string, string>>> | undefined,
): Readonly<Record<string, string>> => {
  if ((env?.FY_SESSION_ID?.trim() ?? '') !== '') return {};
  const terminal = env?.[TERMINAL_NAME_ENV]?.trim() ?? '';
  return {
    ...(terminal === '' ? {} : { [TERMINAL_QUERY]: terminal }),
    ...(env?.FY_UNATTENDED === '1' ? { [UNATTENDED_QUERY]: '1' } : {}),
  };
};

/** Whose script it is: a ferret's, by its name, or nobody's that is known. */
export interface ScriptName {
  readonly name?: string;
}

/** Who a message is kept as, as far as this line needs it. */
interface KeptAuthor {
  readonly kind: string;
  readonly name?: string | undefined;
  readonly feature?: string | undefined;
}

/**
 * What is kept under a part's name and is the owner's all the same, so no line ever stands in front of it: their ANSWERS (`Asks`: a press, or words about
 * an item), and a turn that holds SEVERAL messages with words they typed among them.
 */
const OWNERS_FEATURES: ReadonlySet<string> = new Set(['Asks', 'Several']);

/**
 * What sent a message that is kept under the owner and that they did not type: a script, or the part of Ferretry it names. `undefined` for the owner's own
 * words and answers, and for everybody else's.
 */
export const automaticSourceOf = (by: KeptAuthor | undefined): AutomaticSource | undefined => {
  if (by?.kind !== 'owner' || by.feature === undefined || OWNERS_FEATURES.has(by.feature)) return undefined;
  if (by.feature !== SCRIPT_FEATURE) return { kind: 'ferretry', part: by.feature };
  return by.name === undefined ? { kind: 'computer' } : { kind: 'script', ferret: by.name };
};

/** Whether a message that is kept under the owner was not theirs: a script's, or Ferretry's own sentence. */
export const isAutomatic = (by: KeptAuthor | undefined): boolean => automaticSourceOf(by) !== undefined;

/** A command for the agent's own program (`/compact`, `!ls`) works only as the first thing in the box. A path (`/srv/ci.txt: red`) is no command. */
const COMMAND = /^\s*(?:!|\/[a-z][\w:-]*(?:\s|$))/iu;

/** The tag older sentences of Ferretry's open with. The line says it now, so it is not typed a second time. */
const OLD_TAG = /^\s*\[ferretry\] /u;

/** The message as its ferret reads it: a script's and Ferretry's own with the line in front, but for a command; any other as it is. */
export const withItsLine = (by: KeptAuthor | undefined, message: string): string => {
  const source =
    by?.kind === 'ferretry'
      ? { kind: 'ferretry' as const, ...(by.feature === undefined ? {} : { part: by.feature }) }
      : automaticSourceOf(by);
  if (source === undefined || COMMAND.test(message)) return message;
  return automaticMessage(source, source.kind === 'ferretry' ? message.replace(OLD_TAG, '') : message);
};

const HEAD = '[automatic message · from ';
const TAIL = ' · not typed by the owner]';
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

/** The message with its first line; one of a single line stands on it. */
export const automaticMessage = (source: AutomaticSource, message: string): string =>
  `${HEAD}${wordsOf(source)}${TAIL}${message.trim().includes('\n') ? '\n' : ' '}${message}`;

const sourceOf = (words: string): AutomaticSource | undefined => {
  if (words === COMPUTER) return { kind: 'computer' };
  if (words === FERRETRY) return { kind: 'ferretry' };
  const part = /^Ferretry \(([^()]+)\)$/u.exec(words)?.[1];
  if (part !== undefined) return { kind: 'ferretry', part };
  const ferret = words.startsWith(SCRIPT) ? words.slice(SCRIPT.length) : '';
  return ferret === '' ? undefined : { kind: 'script', ferret };
};

/** What Claude Code records a pasted message as, whole: every message of more than one line is pasted. */
const PASTED = /^\s*<pasted_content(?:\s[^>]*)?>\n?([\s\S]*?)\n?<\/pasted_content(?:\s[^>]*)?>\s*$/u;

/** Where a message says it comes from, and what it says; `undefined` when it does not begin with that line. */
export function parseAutomaticMessage(
  text: string,
): { readonly source: AutomaticSource; readonly message: string } | undefined {
  const given = (PASTED.exec(text)?.[1] ?? text).trimStart();
  const end = given.indexOf(TAIL);
  if (!given.startsWith(HEAD) || end < 0) return undefined;
  const words = given.slice(HEAD.length, end);
  const source = words.includes('\n') ? undefined : sourceOf(words);
  const below = given.slice(end + TAIL.length);
  return source === undefined || !/^[ \n]/u.test(below) ? undefined : { source, message: below.slice(1) };
}

/** The message behind its line, as its writer worded it; any other message as it is. Who knows a message by its first words asks this. */
export const withoutItsLine = (text: string): string => parseAutomaticMessage(text)?.message ?? text;
