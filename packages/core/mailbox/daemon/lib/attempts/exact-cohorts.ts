/** One send that could own a compatible record. An unanswered hand may still acquire a protocol key. */
export interface ProofCandidate {
  readonly sendId: string;
  readonly ready: boolean;
}

/** Canonical identity, with every send that may own this record; compatibility is decided by the caller's facts. */
export interface PossibleRecord {
  readonly recordId: string;
  readonly sendIds: readonly string[];
}

export interface ProofCohort {
  readonly sendIds: readonly string[];
  readonly recordIds: readonly string[];
  /** Present only when EVERY candidate in this connected group has its own compatible record. */
  readonly assignment?: ReadonlyMap<string, string>;
}

/**
 * Shared possible records join candidates. Every joined group is proved together or withheld together; the
 * order of sends never makes a partial group certain. Bounded augmenting paths find a complete assignment,
 * including cases a greedy first match misses. More than 32 candidates receives no verdict.
 */
export function exactCohorts(
  candidates: readonly ProofCandidate[],
  possible: readonly PossibleRecord[],
): readonly ProofCohort[] {
  const sends = new Map(candidates.map(candidate => [candidate.sendId, candidate]));
  const records = new Map<string, Set<string>>();
  const edges = new Map<string, Set<string>>();
  for (const record of possible) {
    const owners = records.get(record.recordId) ?? new Set<string>();
    for (const sendId of record.sendIds) {
      if (!sends.has(sendId)) continue;
      owners.add(sendId);
      const shown = edges.get(sendId) ?? new Set<string>();
      shown.add(record.recordId);
      edges.set(sendId, shown);
    }
    records.set(record.recordId, owners);
  }
  const visited = new Set<string>();
  const groups: ProofCohort[] = [];
  for (const first of edges.keys()) {
    if (visited.has(first)) continue;
    const sendIds = [first];
    const recordIds = new Set<string>();
    visited.add(first);
    for (let at = 0; at < sendIds.length; at += 1) {
      for (const recordId of edges.get(sendIds[at]!)!) {
        if (recordIds.has(recordId)) continue;
        recordIds.add(recordId);
        for (const owner of records.get(recordId)!) {
          if (visited.has(owner)) continue;
          visited.add(owner);
          sendIds.push(owner);
        }
      }
    }
    const group = { sendIds, recordIds: [...recordIds] };
    if (sendIds.length > 32 || recordIds.size < sendIds.length || sendIds.some(id => !sends.get(id)!.ready)) {
      groups.push(group);
      continue;
    }
    const held = new Map<string, string>();
    const assign = (sendId: string, tried: Set<string>): boolean => {
      for (const recordId of edges.get(sendId)!) {
        if (tried.has(recordId)) continue;
        tried.add(recordId);
        const owner = held.get(recordId);
        if (owner !== undefined && !assign(owner, tried)) continue;
        held.set(recordId, sendId);
        return true;
      }
      return false;
    };
    if (sendIds.every(id => assign(id, new Set())))
      groups.push({ ...group, assignment: new Map([...held].map(([recordId, sendId]) => [sendId, recordId])) });
    else groups.push(group);
  }
  return groups;
}
