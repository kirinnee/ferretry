/**
 * The vault's SAVED secrets as a masked index needs them: the kernel's `SavedRedaction`.
 *
 * An index of masked text (the agenda's and the board's full-text indexes) is made under the secrets the vault HOLDS, and only those:
 * - `read` masks with the vault alone. No value typed into a ferret and no login or seed a provider contributes is in it, because they
 *   change outside the vault's versioning and live for one read; they are masked in the ANSWER, by the live redaction.
 * - `version` is the vault's durable name of its saved secrets (`SecretVault.savedVersion`): it moves exactly when one is added, changed
 *   or deleted and is the same after a restart, so an index is made again for those and for nothing else.
 *
 * It takes the vault only as what it is used for (values to match, and a version), so it adds no holder of the vault's plaintext.
 */
import type { SavedRedaction } from '@ferretry/kernel/contract';
import { VaultRedaction } from './read-scope.ts';
import type { MaskInput } from './redaction.ts';

export function savedRedaction(vault: MaskInput & { savedVersion(): Promise<string> }): SavedRedaction {
  const masks = new VaultRedaction(vault);
  return { read: async fn => await masks.read(fn), version: async () => await vault.savedVersion() };
}
