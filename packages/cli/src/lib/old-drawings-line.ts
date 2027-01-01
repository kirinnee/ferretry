import { oldDrawings } from '@ferretry/std/drawn-parts';

/**
 * WHAT A COMMAND ADDS TO ITS ANSWER when the text a ferret gave it draws in a language that is no longer drawn: one line, on the error stream, so an answer
 * in JSON stays one. The text was taken as it is. It is asked of every command of a plugin that did its work, for a text goes to an item, a task, a topic
 * or another ferret by many of them.
 */
export class WrittenTexts {
  readonly #texts: string[] = [];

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
    const words = [typed.args, ...Object.values(typed.options)].flat().filter(word => typeof word === 'string');
    const names = [...new Set([...this.#texts, ...words].flatMap(oldDrawings))];
    if (names.length === 0) return undefined;
    const parts = names.includes('fy-render')
      ? 'graph, sequence, state, chart or interactive'
      : 'graph, sequence, state or chart';
    return names.length === 1
      ? `${names[0]} shows as code here. Write it as ${parts}.`
      : `${names.join(' and ')} show as code here. Write them as ${parts}.`;
  }
}
