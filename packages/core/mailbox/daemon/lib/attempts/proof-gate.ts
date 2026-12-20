import type { LedgerRecord, ObservedHumanInput, SendEvidence, SessionId } from '../../../contract/index.ts';

export interface PermittedEvidence {
  readonly evidence: SendEvidence;
  readonly aliases?: readonly string[];
}

export interface ProofGateQuery {
  readonly ferret: SessionId;
  readonly rows: readonly LedgerRecord[];
  readonly inputs: readonly ObservedHumanInput[];
}

export interface ProofGateResult {
  readonly claimed: ReadonlySet<string>;
  /** Missing: ordinary matcher. Null: positive evidence remains ambiguous. A value: canonical assigned evidence. */
  readonly delivered: ReadonlyMap<string, PermittedEvidence | null>;
}

export type SendProofGate = (query: ProofGateQuery) => Promise<ProofGateResult | undefined>;

/** Every known name of a consumed record stays unavailable, even after its mixed cohort has ended. */
export function evidenceClaims(rows: readonly LedgerRecord[]): Set<string> {
  return new Set(
    rows.flatMap(row => [...(row.evidence === undefined ? [] : [row.evidence.key]), ...(row.evidenceAliases ?? [])]),
  );
}

/** A broken mixed-cohort read is doubt, never proof of absence. Untyped work still takes its ordinary path. */
export async function gateProofs(
  gate: SendProofGate | undefined,
  query: ProofGateQuery,
): Promise<ProofGateResult | undefined> {
  if (gate === undefined) return undefined;
  try {
    return await gate(query);
  } catch {
    if (!query.rows.some(row => row.owner === 'tail')) return undefined;
    return {
      claimed: evidenceClaims(query.rows),
      delivered: new Map(
        query.rows
          .filter(
            row => row.owner !== 'tail' && row.untyped !== true && row.fate !== 'delivered' && row.fate !== 'withdrawn',
          )
          .map(row => [row.sendId, null]),
      ),
    };
  }
}
