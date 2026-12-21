import type { VaultCleanupTurn } from '@ferretry/kernel/contract';
import type { Needer } from '@ferretry/kernel/manifest';
import type { SecretName, VaultApi } from '../../../contract/index.ts';
import type { SecretDirectory } from './vault.ts';
import type { MintLedger } from './mint-ledger.ts';
import type { EveryTerminalMarks } from './every-terminal.ts';
import { UndeclaredSecretError } from './reach.ts';
import { isPlainName } from './resolve.ts';

interface CreateOnlyContext {
  readonly directory: Pick<SecretDirectory, 'putNewIdentified' | 'writeIdentity' | 'removeIf'>;
  readonly mints: Pick<MintLedger, 'record' | 'mintedBy' | 'forget'>;
  readonly everyTerminal: Pick<EveryTerminalMarks, 'withTurn' | 'names'>;
  readonly cleanup?: VaultCleanupTurn | undefined;
  readonly changed: () => void;
  readonly auditCreate: (
    plugin: string,
    name: string,
    outcome: 'succeeded' | 'refused',
    action?: 'import-create' | 'import-take-back',
  ) => Promise<void>;
  readonly filedSame: (name: SecretName, value: string) => Promise<boolean>;
}

/** The create-only authority: namespace, durable ownership before value, and exact-write take-back. No value is read here. */
export function createOnlyFor(
  needer: Needer,
  context: CreateOnlyContext,
): Required<Pick<VaultApi, 'putNew' | 'takeBackNew' | 'filedSame'>> {
  const { directory, mints, everyTerminal, changed, auditCreate } = context;
  const prefixes = needer.permissions.createSecretPrefixes;
  const mayName = (name: string): boolean =>
    isPlainName(name) &&
    (prefixes === undefined ||
      prefixes.some(
        prefix => /^[A-Z][A-Z0-9_]{1,30}_$/u.test(prefix) && name.startsWith(prefix) && name.length > prefix.length,
      ));
  return {
    putNew: async (name, value) => {
      const secret = String(name) as SecretName;
      if (!mayName(secret)) throw new UndeclaredSecretError(needer, secret, 'write');
      const written = await directory.putNewIdentified(
        secret,
        value,
        async write => await mints.record(needer.id, secret, write),
      );
      if (written.kind === 'exists') {
        await auditCreate(needer.id, secret, 'refused');
        return 'exists';
      }
      changed();
      await auditCreate(needer.id, secret, 'succeeded');
      return 'stored';
    },
    takeBackNew: async name => {
      const secret = String(name) as SecretName;
      if (!mayName(secret)) return false;
      const write = await directory.writeIdentity(secret);
      // A durable record without a committed value is finished: there is nothing to delete, and a fresh create can retry.
      if (write === undefined || !(await mints.mintedBy(needer.id, secret, write, { throwOnDamage: true })))
        return false;
      if (context.cleanup === undefined) return 'kept';
      const removed = await context.cleanup.run(
        secret,
        async referenced =>
          await everyTerminal.withTurn(
            async () =>
              await directory.removeIf(
                secret,
                write,
                async () => !referenced() && !(await everyTerminal.names()).has(secret),
              ),
          ),
      );
      if (removed === true) {
        await mints.forget(secret, write).catch(() => undefined);
        changed();
        await auditCreate(needer.id, secret, 'succeeded', 'import-take-back');
      }
      return removed;
    },
    filedSame: async (name, value) => {
      const secret = String(name) as SecretName;
      return mayName(secret) && (await context.filedSame(secret, value));
    },
  };
}
