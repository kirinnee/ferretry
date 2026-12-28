/**
 * A preset form's secret slot holds a REFERENCE (`${secret:NAME}`) or a KEY the person pastes. A value that is not a
 * reference is a key: the field masks it, the form files it in the Vault and the login holds the reference.
 *
 * The judgement is the daemon's own, not a second grammar: the reference grammar is the Vault contract's
 * (`secretReferencesIn`, `malformedSecretReference`) and what a stored variable may hold is this plugin's
 * `storedEnvironmentIssue` — the very checks `login.add` runs. The value is judged and dropped; no sentence here
 * ever carries it.
 */

import { malformedSecretReference, secretReferencesIn } from '@ferretry/core-vault/contract';
import { storedEnvironmentIssue } from '../../contract/index.ts';

/** What is said when the person answers "replace" and the key field was emptied meanwhile (the page went to the background). */
export const KEY_EMPTIED = 'The key field was emptied while this page was in the background. Paste the key again.';

/**
 * The sentence a text a person pasted AS A KEY breaks, or `undefined` when it may be filed: text that starts like a reference
 * (`${…`) or is only the name of a secret the Vault holds is a mistake, never a key, and filing it would replace the good key
 * under that name. So is a text with a space or a line break IN it (more than the key was copied), unless `phrase` says the slot is no
 * plain key (a preset of the person's own may ask for a whole header). The text is judged and dropped; the sentence never carries it.
 */
export function keyTextIssue(text: string, held: ReadonlySet<string>, phrase = false): string | undefined {
  const typed = text.trim();
  if (typed.startsWith('${'))
    return 'That is written like a reference to a saved secret, not a key. Paste the key itself.';
  if (held.has(typed)) return `${typed} is the name of a saved secret, not a key. Paste the key itself.`;
  if (!phrase && /\s/u.test(typed)) return 'There is a space or a line break in it. Paste the key alone.';
  return undefined;
}

/** Whether a secret slot's text is empty or a reference the daemon would accept: the only text shown as plain text. */
export function isSecretReference(name: string, value: string): boolean {
  const text = value.trim();
  if (text === '') return true;
  return (
    secretReferencesIn(text).length > 0 &&
    malformedSecretReference(text) === undefined &&
    storedEnvironmentIssue(name, text) === undefined
  );
}
