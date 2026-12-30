/**
 * WORDS THAT COME IN WHOLE: a command that takes somebody's words (the owner's, or a quote of them) reads them from standard input when a single `-`
 * stands in their place, so quotes, line breaks and signs in them arrive unchanged.
 *
 * ONE reader for every command of every plugin half. It takes what the command was given, reads standard input ONCE when asked, and answers
 * the words in the same order. Pure apart from the read it is handed, and total: a refusal is a {@link WordsInputRefusal} with its sentence.
 */

/** What the reader needs of the shell: all of standard input as text, and whether standard input is a terminal (nobody pipes). */
export interface WordsSource {
  readonly readStdin: () => Promise<string>;
  readonly stdinIsTty: boolean;
}

/** One place that takes words: how it is typed (`--ask`, `the words`) and what it was given. */
export interface WordsSlot {
  readonly name: string;
  readonly value: string | undefined;
}

/** The sentence of a refusal, said to the person at the shell. */
export class WordsInputRefusal extends Error {
  override readonly name = 'WordsInputRefusal';
}

/** What a slot holds when its words are to be read from standard input. */
export const FROM_INPUT = '-';

/** What the help of every option that takes such words says. */
export const FROM_INPUT_HELP = '- reads it from standard input';

/** The command as it is typed with a quoted here-document, the way a refusal shows it. */
const shown = (command: string): string => `${command} <<'EOF'\n<the words>\nEOF`;

/** Whether `value` is the single `-` that asks for standard input. */
export const isFromInput = (value: string | undefined): boolean => value === FROM_INPUT;

/** The words of a here-document without its last line break (one, and nothing else). */
export const withoutLastBreak = (text: string): string => text.replace(/\r?\n$/u, '');

/**
 * The words of each slot: as given, or, for a slot that holds a single `-`, read from standard input. `command` is the command typed with
 * `-` in place of the words (`fy task clarify F12 -`), shown in a here-document when the refusal has to teach it.
 *
 * Refused: two slots that hold `-` (standard input is read once), a terminal on standard input (never waited for), and nothing on it.
 */
export async function wordsFromInput(
  source: WordsSource,
  command: string,
  slots: readonly WordsSlot[],
): Promise<readonly (string | undefined)[]> {
  const asking = slots.filter(slot => isFromInput(slot.value));
  if (asking.length === 0) return slots.map(slot => slot.value);
  const [only, second] = asking;
  if (second !== undefined)
    throw new WordsInputRefusal(
      `${asking.map(slot => slot.name).join(' and ')} both ask for standard input, and it can be read once: give one of them as words on the command line.`,
    );
  const how = `Pipe them in with a quoted here-document, so that quotes, line breaks and signs arrive unchanged:\n${shown(command)}`;
  if (source.stdinIsTty)
    throw new WordsInputRefusal(
      `${(only as WordsSlot).name} is "-": it reads standard input, and nothing is piped in here. ${how}`,
    );
  const words = withoutLastBreak(await source.readStdin());
  if (words.trim() === '')
    throw new WordsInputRefusal(
      `${(only as WordsSlot).name} is "-" and standard input is empty: no words arrived. ${how}`,
    );
  return slots.map(slot => (slot === only ? words : slot.value));
}

/** What the taker needs of the shell: the terminal (is standard input one?) and the file reader (`-` is standard input). */
export interface WordsShell {
  readonly io: { readonly isTty: boolean; readonly stdinIsTty?: boolean | undefined };
  readonly readText?: ((path: string) => Promise<string>) | undefined;
}

const kebab = (name: string): string => name.replace(/[A-Z]/gu, letter => `-${letter.toLowerCase()}`);

/**
 * The reader as a verb uses it: of the entries of an options object, or of the positional words, those that are a single `-` come from
 * standard input. `command` is the command typed with `-` in place of the words, as a refusal shows it.
 */
export function wordsTaker(shell: WordsShell) {
  const source: WordsSource = {
    readStdin: async () => {
      if (shell.readText === undefined)
        throw new WordsInputRefusal('standard input cannot be read here: give the words on the command line');
      return await shell.readText(FROM_INPUT);
    },
    stdinIsTty: shell.io.stdinIsTty ?? shell.io.isTty,
  };
  return {
    /**
     * `held` with the words of every named entry that is a single `-` read from standard input, or `undefined` when none asks (the caller
     * keeps what it has, untouched: `held` is never returned, since awaiting it would make a reader of its fields look at `then`). `alsoAsking` names another place of the same
     * command whose words are `-` too: standard input is read once, so the command is refused when any entry of `held` asks as well.
     */
    async flags<H extends object>(
      held: H,
      names: readonly string[],
      command: string,
      alsoAsking?: string,
    ): Promise<H | undefined> {
      const given = held as Readonly<Record<string, unknown>>;
      const asking = names.filter(name => {
        const value = given[name];
        return typeof value === 'string' && isFromInput(value);
      });
      if (asking.length === 0) return undefined;
      const slots: WordsSlot[] = [
        ...asking.map(name => ({ name: `--${kebab(name)}`, value: FROM_INPUT })),
        ...(alsoAsking === undefined ? [] : [{ name: alsoAsking, value: FROM_INPUT }]),
      ];
      const typed = asking.map(name => `--${kebab(name)} ${FROM_INPUT}`).join(' ');
      const read = await wordsFromInput(source, `${command} ${typed}`, slots);
      return { ...held, ...Object.fromEntries(asking.map((name, at) => [name, read[at]])) };
    },
    /** The words typed one by one (joined by a space), or what standard input holds when the one word is `-`. */
    async positional(words: readonly string[], command: string): Promise<string> {
      const [only, ...more] = words;
      if (only === undefined || more.length > 0 || !isFromInput(only)) return words.join(' ');
      const [read] = await wordsFromInput(source, `${command} ${FROM_INPUT}`, [
        { name: 'the words', value: FROM_INPUT },
      ]);
      return read as string;
    },
  };
}
