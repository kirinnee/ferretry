/** A redaction scope that behaves like the real Vault's size rule, so a caller that masks a long text synchronously cannot pass a test. */
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';

/** The most characters the Vault's synchronous `text` takes (core/vault `SYNC_MASK_LIMIT`, kernel contract `RedactionScope.text`); above it the real one throws. */
const SYNC_TEXT_LIMIT = 64 * 1024;

/**
 * `text` with the Vault's 64 KiB rule, `textAsync` for a text of any size; each replaces every secret with a marker. `fingerprint` names
 * the set of secrets as the real vault's does: equal exactly when the set is. The list is read at each use, so a test that pushes a
 * secret onto it changes what is masked AND the fingerprint from then on.
 */
const vaultLikeScope = (secrets: readonly string[] = []): RedactionScope => {
  const mask = (s: string): string => secrets.reduce((text, secret) => text.split(secret).join('[masked]'), s);
  return {
    text: (s: string) => {
      if (s.length > SYNC_TEXT_LIMIT)
        throw new Error(`${s.length} characters are too large for the synchronous text; use textAsync`);
      return mask(s);
    },
    textAsync: async (s: string) => mask(s),
    fingerprint: () => `fp:${secrets.join('\u0000')}`,
  } as RedactionScope;
};

/** A vault that knows `secrets` and enforces the synchronous size rule. */
export const vaultLikeRedaction = (secrets: readonly string[] = []): Pick<Redaction, 'read'> => ({
  read: async fn => await fn(vaultLikeScope(secrets)),
});
