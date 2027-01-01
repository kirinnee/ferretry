import { oldDrawingsLine } from '@ferretry/std/drawn-parts';

/**
 * The plugins whose commands write what a person reads in the app: an item, a task with its spec, design, plan and comments, a topic, a loop. A text for another place
 * hears nothing: GitHub draws Mermaid itself, and a terminal draws nothing.
 */
const READ_IN_THE_APP: ReadonlySet<string> = new Set(['asks', 'board', 'rounds', 'topics']);

/**
 * WHAT A COMMAND ADDS TO ITS ANSWER when the text a ferret gave it draws in a language that is no longer drawn: one line, on the error stream, so an answer
 * in JSON stays one. The text was taken as it is.
 */
export class WrittenTexts {
  readonly #texts: string[] = [];

  constructor(private readonly plugin: string) {}

  /** A text the command read from a file or from standard input. */
  add(text: string): string {
    this.#texts.push(text);
    return text;
  }

  /** The line, or nothing: the words typed on the command line count as well. */
  line(typed: {
    readonly args: readonly string[];
    readonly options: Readonly<Record<string, unknown>>;
  }): string | undefined {
    if (!READ_IN_THE_APP.has(this.plugin)) return undefined;
    const words = [typed.args, ...Object.values(typed.options)].flat().filter(word => typeof word === 'string');
    return oldDrawingsLine([...this.#texts, ...words]);
  }
}
