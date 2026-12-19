import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the Live replies plugin's one real-redaction test proves a secret never leaves in a draft,
 * so it drives the Vault's REAL daemon-side redaction (`VaultRedaction`, `KeyedMatcher`, `EphemeralValues`) instead of a fake
 * that would only assert what it was told. Only `@ferretry/plugin-streaming` tests may reach `@ferretry/core-vault`'s daemon half.
 */
export function streamingRealRedactionExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-streaming' &&
    edge.toPkg?.name === '@ferretry/core-vault' &&
    edge.toArea === 'daemon'
  );
}
