/**
 * THE WORDS THAT ARE GONE, and the one sentence each is refused with. A ferret that ran over an update still has the old
 * prompt in its head and types the old command from memory, so every sentence ends in the WHOLE new command, ready to be
 * pasted, with the arguments that were typed carried over where that is easy. Nothing is run and nothing is sent to the
 * daemon: the line is refused before it is resolved, exit 2.
 *
 * ONE FORM for every owner: `fy: \`fy card\` is gone. <why, when it needs saying>. Type: <the whole new command>`.
 *
 * An entry is a verb that no longer exists (`words`), or a flag of a verb that stays (`words` plus `flag`). A verb a plugin
 * really declares wins over an entry that names it; a gone flag does not, since its verb stays. The longest match wins.
 * `fy help card` and `fy card --help` get the sentence too. The lists belong to the owners of the words and are only gathered
 * here; the mechanism knows no word of any of them.
 */
import { GONE_BOARD_WORDS } from './gone-board.ts';
import { GONE_LOOP_WORDS } from './gone-loops.ts';

/** What was typed after the program name, taken apart once for every sentence. */
export interface TypedLine {
  readonly binary: string;
  /** The words after the verb that are not flags and not the value of one: the ids and the texts. */
  readonly args: readonly string[];
  /** The value of a flag as typed (`--why x` or `--why=x`); `true` for a flag typed without one. */
  readonly flag: (name: string) => string | true | undefined;
  /** Everything typed after the verb words, as it was typed and quoted for a shell. */
  readonly rest: string;
  /** The whole line again with these flags (and their values) left out. */
  readonly without: (...names: readonly string[]) => string;
}

export interface GoneWord {
  /** The verb line that is gone (`['round', 'design']`), or the verb a gone flag belonged to (`['round', 'start']`). */
  readonly words: readonly string[];
  /** A flag of that verb that is gone: the entry matches only when one of them was typed. */
  readonly flag?: readonly string[];
  /** What is gone as the sentence names it, when it is not the verb line itself (`--fixer`, `--verifier`). */
  readonly name?: string;
  /** Several things are gone at once: "are", not "is". */
  readonly plural?: true;
  /** Why, in one short sentence, when the new way is not plain from the command. */
  readonly why?: string;
  /** The verb line that replaces it: every typed argument follows the new words. */
  readonly now?: readonly string[];
  /** The whole new command, when it is not just the new words with the typed arguments behind them. */
  readonly command?: (typed: TypedLine) => string;
}

const goneList = (): readonly GoneWord[] => [...GONE_LOOP_WORDS, ...GONE_BOARD_WORDS];

const isFlag = (token: string): boolean => token.startsWith('-') && token !== '-' && !/^-\d/u.test(token);
const nameOf = (token: string): string => token.replace(/^-+/u, '').split('=')[0] as string;

/** A token written so that a shell reads it back as one word. */
export const quoted = (token: string): string =>
  /^[A-Za-z0-9_@%+=:,./-]+$/u.test(token) ? token : `'${token.replace(/'/gu, `'\\''`)}'`;

/** Where the text begins: all that stands after a lone `--` is text, never a flag. */
const textFrom = (tokens: readonly string[]): number => {
  const at = tokens.indexOf('--');
  return at < 0 ? tokens.length : at;
};

const typedOf = (binary: string, tokens: readonly string[], verbWords: number): TypedLine => {
  const values = new Map<string, string | true>();
  const args: string[] = [];
  const flags = textFrom(tokens);
  for (let at = verbWords; at < tokens.length; at += 1) {
    const token = tokens[at] as string;
    if (at >= flags || !isFlag(token)) {
      args.push(token);
      continue;
    }
    const equals = token.indexOf('=');
    if (equals > 0) {
      values.set(nameOf(token), token.slice(equals + 1));
      continue;
    }
    const next = tokens[at + 1];
    if (next !== undefined && at + 1 < flags && !isFlag(next)) {
      values.set(nameOf(token), next);
      at += 1;
      continue;
    }
    values.set(nameOf(token), true);
  }
  return {
    binary,
    args,
    flag: name => values.get(name),
    rest: tokens.slice(verbWords).map(quoted).join(' '),
    without: (...names) => {
      const dropped = new Set(names);
      const kept: string[] = [];
      for (let at = 0; at < tokens.length; at += 1) {
        const token = tokens[at] as string;
        if (at >= flags || !isFlag(token) || !dropped.has(nameOf(token))) {
          kept.push(token);
          continue;
        }
        const next = tokens[at + 1];
        if (!token.includes('=') && next !== undefined && at + 1 < flags && !isFlag(next)) at += 1;
      }
      return `${binary} ${kept.map(quoted).join(' ')}`;
    },
  };
};

/**
 * The sentence a gone word is refused with, or `undefined` when nothing typed is gone. `tokens` are the words after the program
 * name and its global flags; `declared` says whether a plugin really declares a verb line, and that verb then wins.
 */
export function goneWord(
  binary: string,
  tokens: readonly string[],
  declared: (words: readonly string[]) => boolean = () => false,
): string | undefined {
  const typedWords = tokens[0] === 'help' ? tokens.slice(1) : tokens;
  const matching = goneList().filter(
    entry =>
      entry.words.every((word, at) => typedWords[at] === word) && (entry.flag !== undefined || !declared(entry.words)),
  );
  const [entry] = [...matching]
    .filter(each => {
      if (each.flag === undefined) return true;
      const typed = typedOf(binary, typedWords, each.words.length);
      return each.flag.some(name => typed.flag(name) !== undefined);
    })
    .sort((a, b) => b.words.length - a.words.length);
  if (entry === undefined) return undefined;
  const typed = typedOf(binary, typedWords, entry.words.length);
  const gone = entry.name ?? `${binary} ${entry.words.join(' ')}`;
  const command =
    entry.command?.(typed) ?? `${binary} ${(entry.now ?? []).join(' ')}${typed.rest === '' ? '' : ` ${typed.rest}`}`;
  return `${binary}: \`${gone}\` ${entry.plural === true ? 'are' : 'is'} gone.${entry.why === undefined ? '' : ` ${entry.why}`} Type: ${command}`;
}
