/**
 * Board's words that come in whole: the options and positional words of a verb that carry somebody's words read them from standard input when
 * a single `-` stands in their place (the one reader is `@ferretry/std/words-from-input`). The verb handler never sees the `-`: it is given the
 * invocation with the words in its place.
 */
import type { TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { isFromInput, WordsInputRefusal, wordsTaker } from '@ferretry/std/words-from-input';
import type { ShellExtras } from './context.ts';
import { CliInputError } from './errors.ts';

/** Where a verb takes words: the options (as typed, `ask-source` or `askSource`) and, from `from` on, the positional words. */
export interface WordPlaces {
  /** The verb as typed after the binary: `task clarify`. */
  readonly verb: string;
  readonly options?: readonly string[];
  readonly from?: number;
  /** Options of the verb that read a file, where `-` is standard input too: standard input is read once. */
  readonly files?: readonly string[];
}

/** The verb's invocation with every single `-` replaced by what standard input holds; a refusal is Board's own (printed, exit 1). */
export type TakeWords = (invocation: VerbInvocation, places: WordPlaces) => Promise<VerbInvocation>;

const kebab = (name: string): string => name.replace(/[A-Z]/gu, letter => `-${letter.toLowerCase()}`);

export function boardWords(extras: ShellExtras, io: TerminalIo, binary: string): TakeWords {
  const taker = wordsTaker({ io, readText: extras.readText });
  return async (invocation, places) => {
    // The key an option is held under: `ask-source` or `askSource`, whichever was typed.
    const keys = (places.options ?? []).flatMap(name =>
      [kebab(name), name].filter(key => typeof invocation.options[key] === 'string').slice(0, 1),
    );
    const rest = places.from === undefined ? [] : invocation.args.slice(places.from);
    const positional = rest.length === 1 && isFromInput(rest[0]);
    if (!positional && !keys.some(key => isFromInput(invocation.options[key] as string))) return invocation;
    // A file that is `-` reads standard input as well: the words cannot also come from it.
    const file = (places.files ?? []).find(name => [kebab(name), name].some(key => invocation.options[key] === '-'));
    const command = [
      binary,
      places.verb,
      ...(places.from === undefined ? invocation.args : invocation.args.slice(0, places.from)),
    ].join(' ');
    try {
      const taken = await taker.flags(
        invocation.options,
        keys,
        command,
        positional ? 'the words' : file === undefined ? undefined : file.length === 1 ? `-${file}` : `--${kebab(file)}`,
      );
      const args = positional
        ? [...invocation.args.slice(0, places.from), await taker.positional(rest, command)]
        : invocation.args;
      return { ...invocation, args, options: taken ?? invocation.options };
    } catch (error) {
      if (error instanceof WordsInputRefusal) throw new CliInputError(error.message);
      throw error;
    }
  };
}
