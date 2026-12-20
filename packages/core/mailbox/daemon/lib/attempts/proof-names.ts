import type { SendProof, TailRecord, TranscriptEntry } from '@ferretry/core-ferrets/contract';

const nativeIds = (entry: Pick<TranscriptEntry, 'id' | 'data'>): readonly string[] => {
  const data =
    typeof entry.data === 'object' && entry.data !== null && !Array.isArray(entry.data) ? entry.data : undefined;
  return [entry.id, data?.recordId, data?.itemId, data?.messageId].filter(
    (id): id is string => typeof id === 'string' && id !== '',
  );
};

export interface ProofNames {
  readonly canonical: ReadonlyMap<string, string>;
  readonly aliases: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Only native ids or an explicit proof relation link two names. Words and timestamps never make an alias. */
export function proofNames(
  records: readonly Pick<TailRecord, 'recordId' | 'kind'>[],
  proofs: readonly Pick<SendProof, 'key' | 'recordId'>[],
  entries: readonly Pick<TranscriptEntry, 'id' | 'role' | 'data'>[],
): ProofNames {
  const users = new Set(records.filter(record => record.kind === 'user').map(record => record.recordId));
  const relations = new Map<string, Set<string>>();
  for (const proof of proofs) {
    const ids = relations.get(proof.key) ?? new Set<string>();
    ids.add(proof.recordId);
    relations.set(proof.key, ids);
  }
  const canonical = new Map<string, string>();
  const aliases = new Map<string, Set<string>>();
  const ambiguous = new Set<string>();
  const name = (key: string, recordId: string): void => {
    if (ambiguous.has(key) || (users.has(key) && key !== recordId)) return;
    const prior = canonical.get(key);
    if (prior !== undefined && prior !== recordId) {
      canonical.delete(key);
      aliases.get(prior)?.delete(key);
      ambiguous.add(key);
      return;
    }
    canonical.set(key, recordId);
    const names = aliases.get(recordId) ?? new Set<string>();
    names.add(key);
    aliases.set(recordId, names);
  };
  for (const id of users) name(id, id);
  for (const [key, ids] of relations) {
    const only = ids.size === 1 ? ids.values().next().value : undefined;
    if (only !== undefined && users.has(only)) name(key, only);
  }
  for (const entry of entries) {
    if (entry.role !== 'user') continue;
    const direct = new Set(nativeIds(entry).filter(id => users.has(id)));
    if (direct.size > 1) continue;
    let only = direct.values().next().value;
    if (only === undefined) {
      const data =
        typeof entry.data === 'object' && entry.data !== null && !Array.isArray(entry.data) ? entry.data : undefined;
      const candidates = new Set(
        [entry.id, data?.channelSendId].flatMap(key =>
          typeof key === 'string' ? [...(relations.get(key) ?? [])] : [],
        ),
      );
      if (candidates.size === 1) only = candidates.values().next().value;
    }
    if (only !== undefined && users.has(only)) name(entry.id, only);
  }
  return { canonical, aliases };
}
