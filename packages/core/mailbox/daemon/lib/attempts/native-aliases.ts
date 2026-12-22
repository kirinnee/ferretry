import type { SendProof } from '@ferretry/core-ferrets/contract';
import type { LedgerRecord, SendSettlement } from '../../../contract/index.ts';

/** Called in the native projection's EventRetry lane, after any fate publication already in progress. */
export async function publishNativeAlias(
  proof: SendProof,
  deps: {
    readonly rows: () => Promise<readonly LedgerRecord[]>;
    readonly settle: (sendId: string, patch: SendSettlement) => Promise<LedgerRecord | undefined>;
  },
): Promise<void> {
  const owners = (await deps.rows()).filter(
    row => row.owner === 'tail' && row.fate === 'delivered' && row.evidence?.key === proof.recordId,
  );
  // A fate still owed will use the native follower's current alias cache when its own projection runs.
  if (owners.length === 0) return;
  if (owners.length !== 1) throw new Error('the native canonical record has more than one public owner');
  const row = owners[0]!;
  if (proof.key === proof.recordId || row.evidenceAliases?.includes(proof.key)) return;
  const next = await deps.settle(row.sendId, { evidenceAliases: [...(row.evidenceAliases ?? []), proof.key] });
  if (
    next?.owner !== 'tail' ||
    next.fate !== 'delivered' ||
    next.evidence?.key !== proof.recordId ||
    !next.evidenceAliases?.includes(proof.key)
  )
    throw new Error('the exact native proof alias could not be published');
}
