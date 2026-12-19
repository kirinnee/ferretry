import { mintedValueOf, SecretNameSchema, type VaultApi } from '@ferretry/core-vault/contract';
import type { AccessSecrets } from '../lib/ports.ts';

/**
 * The access token in the Vault: written and removed by NAME (the manifest's `mintedSecrets` pattern is all this plugin
 * may mint), and read back only through the Vault's one reader for a secret THIS plugin minted, for the one sanctioned
 * renewal route. Where the Vault does not offer that reader, `read` is absent and the route answers "sign in again".
 */
export function vaultAccess(vault: VaultApi): AccessSecrets {
  const reader = mintedValueOf(vault);
  return {
    put: async (name, value) => await vault.put(SecretNameSchema.parse(name), value),
    remove: async name => await vault.remove(SecretNameSchema.parse(name)),
    ...(reader === undefined
      ? {}
      : { read: async (name: string) => await reader.mintedValue(SecretNameSchema.parse(name)) }),
  };
}
