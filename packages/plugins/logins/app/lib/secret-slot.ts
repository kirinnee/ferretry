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
