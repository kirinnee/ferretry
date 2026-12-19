/** A redaction scope that behaves like the real Vault's size rule, so a caller that masks a long text synchronously cannot pass a test. */
import type { Redaction, RedactionScope, SavedRedaction } from '@ferretry/kernel/contract';

/** The most characters the Vault's synchronous `text` takes (core/vault `SYNC_MASK_LIMIT`, kernel contract `RedactionScope.text`); above it the real one throws. */
const SYNC_TEXT_LIMIT = 64 * 1024;

/**
 * `text` with the Vault's 64 KiB rule, `textAsync` for a text of any size; each replaces every secret with a marker. The list is read at
 * each use, so a test that pushes a secret onto it changes what is masked from then on.
 */
const vaultLikeScope = (secrets: readonly string[] = []): RedactionScope => {
  const mask = (s: string): string =>
    secrets.reduce((text, secret) => (secret === '' ? text : text.split(secret).join('[masked]')), s);
  return {
    text: (s: string) => {
      if (s.length > SYNC_TEXT_LIMIT)
        throw new Error(`${s.length} characters are too large for the synchronous text; use textAsync`);
      return mask(s);
    },
    textAsync: async (s: string) => mask(s),
  } as RedactionScope;
};

/**
 * A vault that knows `secrets` (SAVED) and `typed` values (held for a while, never saved) and enforces the synchronous size rule. Like the
 * daemon's: the live `read` masks both; `saved` masks the saved secrets only and names them by a version that moves when the list does
 * (never for a typed value). Both lists are read at each use.
 */
export const vaultLikeRedaction = (
  secrets: readonly string[] = [],
  typed: readonly string[] = [],
): Pick<Redaction, 'read'> & { readonly saved: SavedRedaction } => ({
  read: async fn => await fn(vaultLikeScope([...secrets, ...typed])),
  saved: {
    read: async fn => await fn(vaultLikeScope(secrets)),
    version: async () => `v${String(secrets.length)}:${secrets.join('\u0000')}`,
  },
});
