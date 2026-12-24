/**
 * What a def holds for an AGENT (`heldForAgents`), as the sentences the owner reads: the ONE place the rule's words pass
 * through the kernel's own masking before they leave the daemon (the held list, the agent's answer, the Request, the file view).
 * A def says each hold twice: `words` (the program, its arguments, an address: what will start) and `plain` (the program
 * and nothing else). A `words` that the kernel's rule for text that may hold a credential does not clear is replaced by
 * `plain` and the file, so an owner is always told which program and which file, and never shown a value that might be a key.
 * No format check of its own: `rawTextHoldsSecret` and `hiddenValue` are the rules every other held sentence passes.
 */
import { hiddenValue, rawTextHoldsSecret } from '@ferretry/std/credential-words';
import { type HeldWords, judgeHeldForAgents } from '../../contract/define.ts';

/** Whether the kernel's rule lets a text be shown: no key-shaped line, nothing a hidden-value rule hides. */
const clear = (text: string): boolean => !rawTextHoldsSecret(text) && !hiddenValue('', text, 'words');

/** The fallback when not even the plain words are clear: a whole sentence with the file, never a value. */
const fileOnly = (path: string): string => `A program or address in ${path} could not be shown safely; see the file.`;

/** One def's holds for one edit, as safe sentences; empty when the def holds nothing. */
export function heldForAgentsSentences(
  def: { heldForAgents?(before: unknown, after: unknown): readonly HeldWords[] },
  path: string,
  before: unknown,
  after: unknown,
): readonly string[] {
  return judgeHeldForAgents(def, before, after).map(({ words, plain }) => {
    if (clear(words)) return words;
    return clear(plain) ? `${plain} (file ${path})` : fileOnly(path);
  });
}
