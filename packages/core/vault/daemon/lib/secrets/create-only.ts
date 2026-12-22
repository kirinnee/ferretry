import type { Needer } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import type { SecretName, VaultApi } from '../../../contract/index.ts';
import type { SecretDirectory } from './vault.ts';
import type { MintLedger } from './mint-ledger.ts';
import { UndeclaredSecretError } from './reach.ts';
import { isPlainName } from './resolve.ts';

interface FilingContext {
  readonly directory: Pick<SecretDirectory, 'putNewIdentified'>;
  readonly mints: Pick<MintLedger, 'record' | 'filedBy'>;
  readonly changed: () => void;
  readonly auditCreate: (plugin: string, name: string, outcome: 'succeeded' | 'refused') => Promise<void>;
}

/** A create-only filing grant: no deletion, cross-config check, or submitted-value comparison. */
export function createOnlyFor(needer: Needer, context: FilingContext): Required<Pick<VaultApi, 'putNew'>> {
  const prefixes = needer.permissions.createSecretPrefixes;
  return {
    putNew: async (name, value, receipt) => {
      const secret = String(name) as SecretName;
      if (
        !isPlainName(secret) ||
        (prefixes !== undefined &&
          !prefixes.some(
            prefix =>
              /^[A-Z][A-Z0-9_]{1,30}_$/u.test(prefix) && secret.startsWith(prefix) && secret.length > prefix.length,
          ))
      )
        throw new UndeclaredSecretError(needer, secret, 'write');
      const request = receipt === undefined ? undefined : z.uuid().parse(receipt);
      const written = await context.directory.putNewIdentified(
        secret,
        value,
        async write => await context.mints.record(needer.id, secret, write, request),
        request === undefined
          ? undefined
          : async write => await context.mints.filedBy(needer.id, secret, write, request),
      );
      if (written.kind === 'exists') {
        await context.auditCreate(needer.id, secret, 'refused');
        return 'exists';
      }
      context.changed();
      await context.auditCreate(needer.id, secret, 'succeeded');
      return 'stored';
    },
  };
}
