/**
 * The DURABLE saved values as a masked index needs them: the kernel's `SavedRedaction`.
 *
 * An index of masked text (the agenda's and the board's full-text indexes) is made under every DURABLE value the daemon HOLDS: the vault's secrets AND
 * the logins' passwords and 2FA seeds the Accounts plugin contributes (`RedactionSources`). A search matches by prefix, so a value written into
 * the index raw could be recovered a character at a time: every durable value is masked into it. Only transient typed values and unsaved memory-only stages
 * are left to the ANSWER, masked there with the live scope, because it lives for a window and never rests on disk.
 *
 * - `read` masks with the vault's sources alone (the vault, and what a declared provider contributes). A declared provider that cannot open
 *   rejects before the masks run, so an index job indexes nothing rather than index unmasked text (S19).
 * - `version` is the ONE durable identity of both stores: a digest of the vault's identity and of Accounts' (each a digest of its sorted
 *   sealed entries, computed once when its document is loaded or written). It is the same after a restart and moves when ANY writer adds,
 *   changes or deletes a sealed value in either store, so an index is made again for those and for nothing else. A store that cannot name its
 *   identity rejects: the index then fails closed.
 *
 * It takes the stores only as what they are used for (values to match, and an identity), so it adds no holder of a plaintext.
 */
import { createHash } from 'node:crypto';
import type { SavedRedaction } from '@ferretry/kernel/contract';
import { VaultRedaction } from './read-scope.ts';
import type { MaskInput } from './redaction.ts';

export function savedRedaction(
  sources: MaskInput,
  stores: {
    readonly vault: { savedVersion(): Promise<string> };
    readonly contributed: { identity(): Promise<string> };
  },
): SavedRedaction {
  const masks = new VaultRedaction(sources);
  let cached: { readonly vault: string; readonly contributed: string; readonly identity: string } | undefined;
  return {
    read: async fn => await masks.read(fn),
    version: async () => {
      const [vault, contributed] = await Promise.all([stores.vault.savedVersion(), stores.contributed.identity()]);
      if (cached?.vault !== vault || cached.contributed !== contributed)
        cached = {
          vault,
          contributed,
          identity: createHash('sha256').update(JSON.stringify({ vault, contributed })).digest('hex'),
        };
      return cached.identity;
    },
  };
}
