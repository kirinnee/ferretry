import { readFileSync } from 'node:fs';

/**
 * Everything a launch says, for a test that looks for a word in it: the words of its command and, for a protocol launch
 * (`sh <file>`), the text of the script that file holds. A test that looks at the command alone finds nothing there, and
 * one that wants a word to be ABSENT would pass for the wrong reason.
 */
export function launchText(
  command: readonly string[],
  read: (file: string) => string = file => readFileSync(file, 'utf8'),
): string {
  const words = command.join(' ');
  return command.at(-2) === 'sh' ? `${words}\n${read(command.at(-1) ?? '')}` : words;
}
