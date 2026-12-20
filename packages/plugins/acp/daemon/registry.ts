/** Keep registry vocabulary and transaction types at this seam: the RG-0 rename changes only these imports. */
import type { RegistryPartProvider as RegistryPartProvider } from '@ferretry/plugin-registry/contract';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { z } from 'zod';
import { AcpHarnessEntrySchema } from '../contract/harness-entry.ts';
import { AcpInstalledHarnessSchema } from '../contract/harness-directory.ts';
import type { AcpEntryInstaller } from './lib/harness-install.ts';
import { harnessScope } from './lib/harness-approval.ts';

const Receipt = z.strictObject({ installed: AcpInstalledHarnessSchema });

/** The registry performs its existing person/passkey approval, then calls apply as one part of its transaction. */
export function harnessPartProvider(
  installer: AcpEntryInstaller,
  approvedReader?: RegistryPartProvider['approvedReader'],
): RegistryPartProvider {
  return {
    kind: 'harness',
    approvedReader,
    async prepare({ part, target, previous }) {
      if (part.kind !== 'harness') throw new LaunchRefusal('This registry part is not an ACP harness');
      const entry = AcpHarnessEntrySchema.parse(part.payload);
      const scope = harnessScope(target);
      const owner = JSON.stringify({ part: part.id, target });
      const old = previous === undefined ? undefined : Receipt.parse(previous.state).installed;
      const prepared = await installer.prepare({ entry, scope, owner }, old);
      return {
        view: prepared.view,
        apply: async ({ provenance }) => await prepared.apply(provenance as JsonValue),
        rollback: prepared.rollback,
      };
    },
    async prepareRemove(receipt) {
      const installed = Receipt.parse(receipt.state).installed;
      if (
        receipt.part.kind !== 'harness' ||
        AcpHarnessEntrySchema.parse(receipt.part.payload).key !== installed.entry.key ||
        installed.owner !== JSON.stringify({ part: receipt.part.id, target: receipt.target })
      )
        throw new LaunchRefusal('This registry receipt does not own the ACP harness');
      return await installer.prepareRemove(installed);
    },
  };
}
