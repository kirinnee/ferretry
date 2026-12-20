import type { RegistryApprovedPart, RegistryPartProvider } from '@ferretry/plugin-registry/contract';
import { canonicalJson } from '@ferretry/std';
import type { AcpInstalledHarness } from '../../contract/harness-directory.ts';
import { AcpHarnessEntrySchema } from '../../contract/harness-entry.ts';

type RegistryTarget = Parameters<RegistryPartProvider['prepare']>[0]['target'];

export const harnessScope = (target: RegistryTarget): AcpInstalledHarness['scope'] =>
  target.scope === 'machine'
    ? { kind: 'machine' }
    : target.scope === 'project'
      ? { kind: 'project', root: target.projectRoot }
      : { kind: 'runtime', runtime: target.runtime };

const same = (left: unknown, right: unknown): boolean => {
  const a = canonicalJson(left);
  const b = canonicalJson(right);
  return a.ok && b.ok && a.text === b.text;
};

/** Only the registry's committed ledger can approve a row; ACP's own state is an install receipt. */
export function registryHarnessApproved(row: AcpInstalledHarness, approved: readonly RegistryApprovedPart[]): boolean {
  return approved.some(item => {
    if (item.part.kind !== 'harness' || row.owner !== JSON.stringify({ part: item.part.id, target: item.target }))
      return false;
    const entry = AcpHarnessEntrySchema.safeParse(item.part.payload);
    return (
      entry.success &&
      same(entry.data, row.entry) &&
      same(harnessScope(item.target), row.scope) &&
      same(item.provenance, row.provenance)
    );
  });
}
