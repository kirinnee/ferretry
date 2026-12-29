/** What a person calls a plugin: the name on the screens first, its id beside it, and a word that fits two is never read as one of them. */
import { pluginWord } from '@ferretry/kernel/contract';

/** A plugin as far as its names go. */
export interface NamedPlugin {
  readonly id: string;
  readonly title: string;
}

/** "Loops (rounds)"; the name alone where the id only repeats it ("Board", "Git accounts"). */
export const nameWithId = ({ id, title }: NamedPlugin): string =>
  title.toLowerCase().replaceAll(' ', '-') === id ? title : `${title} (${id})`;

/** The plugins a typed word fits, by the name on the screens or by the id, in capitals or not. */
export const pluginsNamed = (plugins: readonly NamedPlugin[], typed: string): readonly NamedPlugin[] => {
  const word = typed.trim().toLowerCase();
  return plugins.filter(({ id, title }) => id === word || title.toLowerCase() === word);
};

/** The answer to a word that fits more than one: each of them, whether it is on, and the command that means it alone. */
export const fitsSeveral = (
  typed: string,
  fits: readonly NamedPlugin[],
  command: string,
  running: (id: string) => boolean | undefined,
): string =>
  [
    `"${typed}" fits ${fits.length === 2 ? 'two' : String(fits.length)} plugins; say which one:`,
    ...fits.map(plugin => {
      const on = running(plugin.id);
      const state = on === undefined ? '' : on ? ', on' : ', off';
      return `  ${plugin.title} (${plugin.id})${state}: ${command} ${pluginWord(plugin.id)}`;
    }),
  ].join('\n');
